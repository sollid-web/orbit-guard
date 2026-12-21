# Deploy OrbitGuard to Cloudflare Containers

One Worker sends every request to one container built from the repo's
`Dockerfile` (the app and the API on port 4021). It needs the **Workers Paid**
plan ($5/month): Containers are not on the free plan.

## Once

```bash
cd deploy/cloudflare
npm install
npx wrangler login
# Docker must be running, with the buildx plugin (Ubuntu: sudo apt install docker-buildx)
```

Set the secrets. They are passed to the container as environment variables and
never baked into the image:

```bash
npx wrangler secret put DEPLOYER_SECRET     # demo vault owner (session resets)
npx wrangler secret put AGENT_SECRET        # the agent's key
npx wrangler secret put RELAYER_SECRET      # fee payer for passkey wallets
npx wrangler secret put OPENROUTER_API_KEY  # or OPENAI_API_KEY / ANTHROPIC_API_KEY
```

`AGENT_MODEL` and `LLM_DAILY_RUNS` are plain `vars` in `wrangler.jsonc`.
Public IDs (contracts, oracle, router) come from `.env.example` in the image.

## Deploy

```bash
npx wrangler deploy
```

The first deploy can take several minutes before the container answers.
Afterwards a cold start takes a few seconds.

## Design notes

- **One instance** (`max_instances: 1`, one fixed Durable Object name): the
  agent account has a single sequence number, so two servers would collide.
- **Ephemeral disk**: the replay store of used payment hashes and the audit
  log reset when the container sleeps. Sleep needs 10 minutes without a
  request, while the paywall rejects payments older than `MAX_PAYMENT_AGE_S`
  (300 s), so any forgotten hash is already too old to be accepted again.
  A redeploy also resets them.
- **Client IP**: the Worker overwrites `X-Forwarded-For` with
  `CF-Connecting-IP`, and the container trusts one proxy hop, so the rate
  limits key on the real visitor and can't be spoofed.
