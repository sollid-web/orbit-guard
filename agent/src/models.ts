/**
 * Model backends for the agent loop. The loop in llm.ts speaks one small
 * provider-neutral interface; this file adapts it to:
 *
 *   anthropic    Claude through the Anthropic Messages API (ANTHROPIC_API_KEY)
 *   openrouter   any OpenRouter model, Claude by default (OPENROUTER_API_KEY)
 *   openai       OpenAI chat completions (OPENAI_API_KEY)
 *
 * The provider follows whichever key is set (LLM_PROVIDER picks one when
 * several are). AGENT_MODEL overrides the model, LLM_BASE_URL the endpoint.
 */
import Anthropic from "@anthropic-ai/sdk";

export type ProviderKind = "anthropic" | "openrouter" | "openai";
export type Provider = { kind: ProviderKind; apiKey: string; model: string; baseUrl: string };

export type ToolSpec = {
  name: string;
  description: string;
  strict: true;
  input_schema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
};
export type ToolCall = { id: string; name: string; input: unknown };
/** tool: run the calls · end: final answer · refusal: the model's safety layer stopped · truncated: cut off, never run */
export type Turn = { text: string; calls: ToolCall[]; stop: "tool" | "end" | "refusal" | "truncated" };
export type ToolResult = { id: string; content: string; isError?: boolean };
export interface Conversation {
  next(): Promise<Turn>;
  answer(results: ToolResult[]): void;
}

const DEFAULTS: Record<ProviderKind, { key: string; model: string; baseUrl: string }> = {
  anthropic: { key: "ANTHROPIC_API_KEY", model: "claude-opus-5-5", baseUrl: "https://api.anthropic.com" },
  openrouter: { key: "OPENROUTER_API_KEY", model: "anthropic/claude-sonnet-5.5", baseUrl: "https://openrouter.ai/api/v1" },
  openai: { key: "OPENAI_API_KEY", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1" },
};
const ORDER: ProviderKind[] = ["anthropic", "openrouter", "openai"];

export function pickProvider(env: Record<string, string | undefined> = process.env): Provider | undefined {
  const forced = env.LLM_PROVIDER?.trim().toLowerCase() as ProviderKind | undefined;
  const kind = forced && forced in DEFAULTS ? forced : ORDER.find((k) => env[DEFAULTS[k].key]);
  if (!kind) return undefined;
  const d = DEFAULTS[kind];
  const apiKey = env[d.key];
  if (!apiKey) return undefined;
  return { kind, apiKey, model: env.AGENT_MODEL || d.model, baseUrl: (env.LLM_BASE_URL || d.baseUrl).replace(/\/+$/, "") };
}

export const BUSY = "The AI model is busy or out of free quota. The quota resets at 00:00 UTC; the scripted guardrail tests below work any time.";
export const UNREACHABLE = "The AI service could not be reached, so the agent did nothing more.";

// ------------------------------------------------------------------ OpenAI-compatible (OpenAI, OpenRouter)

type ChatMessage = Record<string, unknown>;

export function openAiConversation(p: Provider, system: string, user: string, tools: ToolSpec[], fetchFn: typeof fetch = fetch): Conversation {
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const fns = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema, strict: true } }));
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${p.apiKey}` };
  if (p.kind === "openrouter") Object.assign(headers, { "x-title": "OrbitGuard", "http-referer": "https://github.com/sollid-web/orbit-guard" });
  // OpenAI's newer models only accept max_completion_tokens; OpenRouter normalises max_tokens.
  const limit = p.kind === "openai" ? { max_completion_tokens: 4_000 } : { max_tokens: 4_000 };

  return {
    async next() {
      let res: Response;
      try {
        res = await fetchFn(`${p.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify({ model: p.model, messages, tools: fns, tool_choice: "auto", parallel_tool_calls: false, ...limit }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        console.error("[llm]", p.kind, e instanceof Error ? e.message : e);
        throw new Error(UNREACHABLE);
      }
      if (!res.ok) {
        console.error("[llm]", p.kind, res.status, (await res.text().catch(() => "")).slice(0, 500));
        throw new Error(res.status === 429 ? BUSY : UNREACHABLE);
      }
      const body = (await res.json()) as { choices?: { message?: ChatMessage & { content?: string | null; refusal?: string | null; tool_calls?: any[] }; finish_reason?: string }[] };
      const choice = body.choices?.[0];
      const msg = choice?.message;
      if (!msg) {
        console.error("[llm]", p.kind, "reply without choices", JSON.stringify(body).slice(0, 500));
        throw new Error(UNREACHABLE);
      }
      const text = (msg.content ?? "").trim();
      if (msg.refusal || choice.finish_reason === "content_filter") return { text: msg.refusal ?? text, calls: [], stop: "refusal" };
      if (choice.finish_reason === "length") return { text, calls: [], stop: "truncated" };
      const calls: ToolCall[] = (msg.tool_calls ?? []).map((c) => {
        let input: unknown = null;
        try {
          input = JSON.parse(c.function?.arguments || "{}");
        } catch {
          // left null: the tool rejects it as malformed input
        }
        return { id: String(c.id), name: String(c.function?.name), input };
      });
      messages.push({ role: "assistant", content: msg.content ?? null, ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
      return { text, calls, stop: calls.length ? "tool" : "end" };
    },
    answer(results) {
      for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `Error: ${r.content}` : r.content });
    },
  };
}

// ------------------------------------------------------------------ Anthropic

/** The one SDK method the loop needs. */
export type AnthropicClient = {
  beta: { messages: { create(p: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage> } };
};

export function anthropicConversation(p: Provider, system: string, user: string, tools: ToolSpec[], client?: AnthropicClient): Conversation {
  const c: AnthropicClient = client ?? new Anthropic({ apiKey: p.apiKey, timeout: 60_000, ...(process.env.LLM_BASE_URL ? { baseURL: p.baseUrl } : {}) });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: user }];
  return {
    async next() {
      let res: Anthropic.Beta.BetaMessage;
      try {
        res = await c.beta.messages.create({
          model: p.model,
          max_tokens: 4_000,
          output_config: { effort: "low" },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          cache_control: { type: "ephemeral" },
          system,
          tools,
          messages,
        });
      } catch (e) {
        if (!(e instanceof Anthropic.APIError)) throw e;
        console.error("[llm]", e.status, e.message);
        throw new Error(e instanceof Anthropic.RateLimitError ? BUSY : UNREACHABLE);
      }
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      if (res.stop_reason === "refusal") return { text, calls: [], stop: "refusal" };
      if (res.stop_reason === "max_tokens") return { text, calls: [], stop: "truncated" };
      const calls = res.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : []));
      if (calls.length) messages.push({ role: "assistant", content: res.content });
      return { text, calls, stop: calls.length ? "tool" : "end" };
    },
    answer(results) {
      messages.push({ role: "user", content: results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.content, is_error: r.isError })) });
    },
  };
}

export function startConversation(p: Provider, system: string, user: string, tools: ToolSpec[]): Conversation {
  return p.kind === "anthropic" ? anthropicConversation(p, system, user, tools) : openAiConversation(p, system, user, tools);
}

/** Name shown in the live trace. */
export const agentName = (p?: Provider) => (!p ? "The agent" : p.kind === "anthropic" || p.model.includes("claude") ? "Claude" : p.model.replace(/^[^/]+\//, ""));
