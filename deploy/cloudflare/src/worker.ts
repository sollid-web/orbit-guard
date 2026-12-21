/**
 * Cloudflare front for OrbitGuard. Every request goes to one container
 * instance running the Express server (app + API).
 *
 * Secrets are set with `wrangler secret put` and handed to the container as
 * environment variables. Nothing secret is baked into the image.
 */
import { Container, getContainer } from "@cloudflare/containers";

interface Env {
  SERVER: DurableObjectNamespace<OrbitGuardServer>;
  DEPLOYER_SECRET: string;
  AGENT_SECRET: string;
  RELAYER_SECRET: string;
  OPENROUTER_API_KEY?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  AGENT_MODEL?: string;
  LLM_DAILY_RUNS?: string;
}

const PASS_THROUGH = [
  "DEPLOYER_SECRET",
  "AGENT_SECRET",
  "RELAYER_SECRET",
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AGENT_MODEL",
  "LLM_DAILY_RUNS",
] as const;

export class OrbitGuardServer extends Container<Env> {
  defaultPort = 4021;
  // The disk is wiped when the container sleeps, including the replay store
  // of used payment hashes. The server only accepts payments younger than
  // MAX_PAYMENT_AGE_S (300 s), and sleep needs at least this long without a
  // request, so any hash it forgets is already too old to be accepted.
  sleepAfter = "10m";
  pingEndpoint = "localhost/health";

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    const envVars: Record<string, string> = { PORT: "4021", TRUST_PROXY: "1" };
    for (const k of PASS_THROUGH) if (env[k]) envVars[k] = env[k]!;
    super(ctx, env, { envVars });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Rate limits key on the client IP. Overwrite (never append to) any
    // X-Forwarded-For a visitor sent, so it can't be spoofed.
    const headers = new Headers(request.headers);
    headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") ?? "0.0.0.0");
    return getContainer(env.SERVER).fetch(new Request(request, { headers }));
  },
};
