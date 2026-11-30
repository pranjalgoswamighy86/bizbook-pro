# BizBook Pro Local LLM Platform — Deployment & Release Plan

Status: design baseline; not production implementation. This plan is grounded in the current repository's shared `src/lib/multi-ai.ts` provider abstraction, Next.js/Railway deployment, and existing AI feature routes.

## Goals

- Offer an internal/private inference option that reduces reliance on external API availability and per-request subscriptions/credits.
- Route Smart Import, Support Chat, Company Valuation qualitative analysis, AI Smart Search, and future AI features through one platform-owned gateway/provider interface.
- Give the model a release-synchronized, searchable description of BizBook Pro source code, modules, dependencies, routes, data model and deployment/update mechanisms.
- Provide observable, fail-safe deployments and staged model updates.

## Non-goals and truthful capability boundaries

- An LLM does not automatically understand or permanently learn every source file, and changing source code does not retrain model weights.
- The release pipeline updates a versioned retrieval/index (RAG) knowledge base, not the model weights. Model binaries are versioned and promoted independently.
- The local model must not be given direct unrestricted database access, shell access, production write access, or raw tenant records.
- Local inference cannot guarantee image/vision capability, equal quality to frontier hosted models, or availability if the Railway service is resource-starved.

## Existing codebase integration points

- Shared provider entry point: `src/lib/multi-ai.ts` (`analyzeWithAI`, currently Gemini → OpenAI → DeepSeek → Anthropic, with ZAI as an emergency fallback).
- AI Smart Import: `src/app/api/ai-import/route.ts`.
- Support Chat: `src/app/api/help-chat/route.ts`; uses help FAQ/guide context and persistent per-user rate limits.
- Company Valuation: `src/app/api/ai-valuation/route.ts`; deterministic valuation calculations are separated in `src/lib/ai-valuation-calculations.ts`; AI is qualitative only.
- AI Smart Search: `src/app/api/ai-smart-search/route.ts`.
- App is Next.js standalone on Railway, Dockerized; app volume mounted at `/app/data`. Main branch auto-deploys. Production app and Postgres currently each have separate services.

## Target topology

1. **BizBook application service** (existing): routes authenticated requests to an internal AI gateway/provider. The app stays responsible for tenant auth, roles, billing/rate limits, validation, and authorization.
2. **Private inference service** (new, separate Railway service): Ollama-compatible or another OpenAI-compatible local inference runtime. No public domain; expose only private service networking. Model files cached on a dedicated persistent volume.
3. **AI gateway/provider module** (inside app initially): provider selection, request budgets, prompt policies, timeouts, retries, health/readiness, circuit breaker, concurrency and telemetry. Avoid a separate gateway service initially unless scale or operational boundaries justify it.
4. **Knowledge indexing job** (CI/release job, not a continuously running production process): extracts allowlisted source/docs/route metadata, chunks and embeds it, then builds a release-specific index artifact. No secrets, environment values, credentials, customer data, or generated database dumps.
5. **Index store**: begin with versioned index files/artifacts or an isolated database schema/service; only select a vector DB after prototype measurements. Index metadata must include app commit, app version, schema/index version, model/embedding model and build timestamp.

## Release synchronization

On each release/main deployment:
- Run a deterministic source extractor against an explicit allowlist (README, docs, source modules, route handlers, Prisma schema, package scripts, CI/workflow, Docker/deployment files).
- Exclude secrets, env files, credentials, private tenant exports, generated build output, dependencies, binaries, and ignored files.
- Produce structured module inventory (route, module, dependency, Prisma model, API, release/update mechanism), chunked text, and embeddings.
- Validate extraction coverage, chunk count, duplicate rate, index format, retrieval tests, and sensitive-pattern scanning.
- Build an immutable index artifact tagged by commit SHA and app version. Do not mutate the currently active index in-place.
- Deploy app release and new index as staged candidates; run smoke/retrieval tests; promote the index only after checks pass. If the index fails, keep previous index active.
- Maintain an explicit release manifest mapping app version/commit to approved index, model artifact/digest, provider settings schema and rollback target.

## Model lifecycle / update safety

- Pin runtime image and model identifier/digest/quantization. Never use an unqualified `latest` model at production startup.
- Model changes are separate candidates: download in staging, verify digest, run benchmark/functional/security evaluations, record memory/latency/token throughput, then approve/promote.
- Use a canary or staged environment before production promotion. Keep the prior model available for rollback; do not auto-delete old weights until retention policy and disk checks pass.
- App code releases may refresh codebase index and compatibility tests; model promotion occurs only when explicitly approved and passes evaluation.
- Runtime auto-update is disabled in production. A monitor may detect newer versions and create an update candidate/recommendation, not silently replace model weights or service images.

## Provider contract (proposed)

Extend the existing provider interface with a local provider and explicit capability metadata (text, JSON structured output, vision, streaming, model ID). The gateway should:
- Select local provider using environment config and health state.
- Enforce request and response size limits, timeouts, concurrency and tenant/user quotas before inference.
- Keep local inference on the private Railway network; application-to-inference authentication should use a private token/secret and service identity where available.
- Implement a circuit breaker and bounded retries only for safe read-only generation; avoid retrying side-effecting import-apply or financial APIs.
- Preserve external provider fallback only when configured, budgeted, and policy permits. Never send tenant data to an external provider without an explicitly authorized configuration/policy.
- Track provider/model/index version, latency, tokens/estimated compute, failure class and feature name; redact prompts, uploaded data, secrets and tenant-identifying values from logs.
- Do not expose model server raw endpoints to clients or allow user-supplied model IDs/URLs.

## Feature requirements

### Smart Import
- Local model handles text/structured extraction; vision/image extraction requires a vision-capable local model. If unavailable, show capability and fallback choice; don't silently send uploads externally.
- Keep existing parsing, source-row reconciliation, partial-preview acknowledgement, validation, duplicate prevention, tenant authorization, GL posting, stock checks and transactionality outside model control.
- AI output is untrusted: strict schema/Zod validation, totals reconciliation, row-level validation, and review/confirmation before apply. Model cannot call database tools.

### AI Support Chat
- Retrieval sources: curated Help FAQs/guides, release-specific software knowledge, and authorized tenant help context when needed.
- Use strict separation: platform software index is shared; company-specific data is fetched through tenant-authorized server tools, never inserted into shared index.
- Retain human escalation, persistent rate limits, ticket routing, safe answer policy and support handoff. Do not let codebase RAG invent account/subscription/payment status.

### Company Valuation
- Preserve `calculateValuation` and valuation calculation tests as deterministic source of numerical outputs.
- LLM only summarizes strengths, risks, limitations and recommendations from validated aggregate inputs; it must not invent/overwrite valuation numbers or present approximate snapshots as audited.
- Validate JSON schema and fallback to the existing normalized summary when inference fails.

### AI Smart Search / future features
- Route through same provider contract; enforce feature-specific prompts, response schemas, access scopes, rate budgets and retrieval policies.

## Railway deployment requirements

- Keep existing BizBook web and PostgreSQL services; add an inference service in the same project/environment, private network only.
- Separate persistent model-cache volume from the app's existing `/app/data` volume. Model cache should not be mounted into the web app.
- Set explicit CPU/RAM resource limits and deployment health/readiness. Add model warm-up, cold-start handling and graceful shutdown.
- Reserve model service memory for OS/runtime and avoid overcommitting the web service. Begin with a small quantized model candidate and measure real quality/latency; do not assume current web-service resources can also host inference.
- App service environment variables should be limited to internal inference URL, provider mode, pinned model identifier, timeout/concurrency and safe fallback policy. Secret tokens remain Railway secrets and never enter Git, build artifacts or logs.
- Confirm Railway private networking DNS/port/service reachability and provider health using a staging environment before production acceptance.
- Current production environment has one app replica, one Postgres replica, no pending staged changes; app deployment is SUCCESS. App service metrics currently report 8 CPU and 8 GiB limit with observed memory average ~0.085 GiB/max ~0.288 GiB over 24 hours. These metrics do not establish a model's requirements or guarantee host capacity. A separate service is recommended.

## Monitoring and operations

- Readiness: runtime up, pinned model loaded, expected model digest, index manifest available and compatible.
- Liveness: process responsiveness; don't mark model load as successful merely because HTTP server starts.
- Metrics: inference request count by feature/provider/model, success/error class, queue depth/concurrency, latency p50/p95, token throughput, memory/CPU, cold-start/model-load time, timeout/circuit-breaker state, active index/app commit.
- Alerts: repeated model-load failures, sustained queue saturation, latency/error threshold, OOM/restart, disk nearing full, stale/invalid index, release/index version mismatch, fallback spike.
- Admin diagnostics should expose status/version/feature capability only; never prompts, user uploads, credentials or sensitive tenant context.
- Scheduled monitoring can detect version updates and propose a candidate; update actions are staged and auditable.

## Implementation phases / acceptance criteria

**Phase 0 — baseline & design (this document):** confirm integration points and infrastructure assumptions.

**Phase 1 — provider contract and local adapter:** provider configuration, local OpenAI-compatible adapter, safe defaults, health/readiness, capability flags, mock-based tests. Existing providers remain available.

**Phase 2 — private inference service in staging:** deploy separate Railway service, pin runtime/model digest, private network only, persistent cache volume, smoke/benchmark, measured resource sizing. No production provisioning in this phase.

**Phase 3 — codebase knowledge index:** source allowlist extractor, chunking/embedding/index manifest, release workflow, retrieval tests, artifact versioning and rollback.

**Phase 4 — feature routing:** integrate Smart Import, Support Chat, Valuation and Smart Search; feature-specific validation and fallback. Tests include provider failure, timeout, tenant boundary, no external fallback without explicit opt-in, JSON invalid output and image capability.

**Phase 5 — operational rollout:** staging soak, canary, observability, alerts, release-manifest compatibility, rollback playbook. Production rollout requires operator approval.

Acceptance: all existing tests/build/type/lint checks pass; new provider and feature tests pass; no public inference endpoint; no model or index updates without pinned digest/manifest and staged validation; no cross-tenant retrieval; no live GST/payment/financial side effects in AI tests; production changes require explicit approval.

## Risks and tradeoffs

- Self-hosted inference reduces external API dependency but adds infrastructure, storage, resource, cold-start and maintenance costs. It is not a guarantee of no AI failures.
- Smaller local models may perform worse at complex spreadsheet interpretation and multilingual support; evaluate with a privacy-safe benchmark set.
- Local text models may not support vision. Smart Import image extraction must use an explicit capability/fallback path.
- Knowledge index can be stale or poisoned if source extraction is not deterministic and allowlisted; index artifacts must be immutable, tested, and versioned.
- Subscription/wallet policy is a product decision: local inference does not automatically bypass tenant entitlements. A provider outage and a tenant's plan entitlement are separate concerns; use a documented grace/fallback policy, not a silent subscription bypass.

## Next engineering action

Implement Phase 1 as a separate PR: local-provider adapter and AI gateway configuration/health contract, with tests and documentation. Keep Railway inference service provisioning, model download, production variable changes, and deployment out of that PR. After Phase 1 passes CI, use an isolated staging Railway environment to measure candidate model/resource requirements before Phase 2.
