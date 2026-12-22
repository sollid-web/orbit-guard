import assert from "node:assert/strict";
import { test } from "node:test";

const { pickProvider, openAiConversation } = await import("../src/models.js");
type ToolSpec = import("../src/models.js").ToolSpec;

const TOOLS: ToolSpec[] = [
  {
    name: "pay",
    description: "Send XLM",
    strict: true,
    input_schema: { type: "object", properties: { to: { type: "string", description: "dest" } }, required: ["to"], additionalProperties: false },
  },
];

/** A fetch that replays canned chat-completions replies and records each request body. */
function scripted(...replies: object[]) {
  const sent: Record<string, any>[] = [];
  const fetchFn = async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    const r = replies.shift();
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
  };
  return { sent, fetchFn: fetchFn as typeof fetch };
}

const reply = (message: object, finish_reason = "stop") => ({ choices: [{ message, finish_reason }] });

test("the provider follows whichever key is set, and LLM_PROVIDER wins", () => {
  assert.equal(pickProvider({}), undefined);
  assert.equal(pickProvider({ ANTHROPIC_API_KEY: "a" })?.kind, "anthropic");
  const or = pickProvider({ OPENROUTER_API_KEY: "k" })!;
  assert.equal(or.kind, "openrouter");
  assert.equal(or.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(or.model, "anthropic/claude-sonnet-5.5");
  const oa = pickProvider({ OPENAI_API_KEY: "k", AGENT_MODEL: "gpt-x" })!;
  assert.equal(oa.kind, "openai");
  assert.equal(oa.baseUrl, "https://api.openai.com/v1");
  assert.equal(oa.model, "gpt-x");
  assert.equal(pickProvider({ OPENAI_API_KEY: "k", OPENROUTER_API_KEY: "k", LLM_PROVIDER: "openai" })?.kind, "openai");
  assert.equal(pickProvider({ LLM_PROVIDER: "openai" }), undefined, "a provider without its key is not configured");
});

test("tools are sent as strict functions and tool calls come back parsed", async () => {
  const { sent, fetchFn } = scripted(reply({ content: "paying", tool_calls: [{ id: "c1", type: "function", function: { name: "pay", arguments: '{"to":"GABC"}' } }] }, "tool_calls"));
  const conv = openAiConversation({ kind: "openai", apiKey: "k", baseUrl: "https://x/v1", model: "m" }, "sys", "hi", TOOLS, fetchFn);
  const turn = await conv.next();
  assert.deepEqual(turn, { text: "paying", calls: [{ id: "c1", name: "pay", input: { to: "GABC" } }], stop: "tool" });
  assert.deepEqual(sent[0].messages, [
    { role: "system", content: "sys" },
    { role: "user", content: "hi" },
  ]);
  assert.deepEqual(sent[0].tools[0], { type: "function", function: { name: "pay", description: "Send XLM", parameters: TOOLS[0].input_schema, strict: true } });
});

test("tool results are returned as tool messages after the assistant turn", async () => {
  const { sent, fetchFn } = scripted(
    reply({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "pay", arguments: "{}" } }] }, "tool_calls"),
    reply({ content: "done" }),
  );
  const conv = openAiConversation({ kind: "openrouter", apiKey: "k", baseUrl: "https://x/v1", model: "m" }, "sys", "hi", TOOLS, fetchFn);
  await conv.next();
  conv.answer([{ id: "c1", content: "rejected ON-CHAIN", isError: true }]);
  const end = await conv.next();
  assert.deepEqual(end, { text: "done", calls: [], stop: "end" });
  assert.equal(sent[1].messages.at(-2).role, "assistant");
  assert.deepEqual(sent[1].messages.at(-1), { role: "tool", tool_call_id: "c1", content: "Error: rejected ON-CHAIN" });
});

test("cut-off replies, refusals and malformed arguments are never executed", async () => {
  const { fetchFn } = scripted(
    reply({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "pay", arguments: '{"to":"GA' } }] }, "length"),
    reply({ content: null, refusal: "I can't help with that" }),
    reply({ content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "pay", arguments: "not json" } }] }, "tool_calls"),
  );
  const conv = openAiConversation({ kind: "openai", apiKey: "k", baseUrl: "https://x/v1", model: "m" }, "s", "u", TOOLS, fetchFn);
  assert.equal((await conv.next()).stop, "truncated");
  assert.equal((await conv.next()).stop, "refusal");
  const bad = await conv.next();
  assert.equal(bad.stop, "tool");
  assert.deepEqual(bad.calls[0].input, null, "unparseable arguments reach the tool as null, which rejects them");
});

test("API failures become plain messages without request details", async () => {
  const { fetchFn } = scripted(new Response('{"error":{"message":"secret detail"}}', { status: 429 }), new Response("boom", { status: 500 }));
  const conv = openAiConversation({ kind: "openai", apiKey: "k", baseUrl: "https://x/v1", model: "m" }, "s", "u", TOOLS, fetchFn);
  await assert.rejects(conv.next(), /busy/);
  await assert.rejects(conv.next(), (e: Error) => /could not be reached/.test(e.message) && !e.message.includes("boom"));
});
