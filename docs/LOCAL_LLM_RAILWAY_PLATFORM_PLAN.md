# BizBook Pro Local LLM Platform

Status: local-only AI gateway implemented in the application. All AI feature routes using `analyzeWithAI` call the private Local LLM; hosted-provider routing and fallback are removed.

## Runtime configuration

- `AI_PROVIDER_MODE=local-only` is the only accepted mode and the default.
- `LOCAL_LLM_BASE_URL` is a private Railway service URL, e.g. `http://local-llm.railway.internal:11434`.
- `LOCAL_LLM_MODEL` is the configured model tag, e.g. `qwen2.5:3b`.
- `LOCAL_LLM_TIMEOUT_MS` is bounded to 15–300 seconds (default 180 seconds).
- `LOCAL_LLM_API_KEY` is an optional private inference credential.

Public inference URLs, embedded URL credentials, hosted-provider modes and fallback are rejected. Gemini, OpenAI, DeepSeek, Anthropic and ZAI integrations are removed.

## Capabilities and limitations

- Help & Support, AI Smart Search, valuation commentary and text/spreadsheet extraction share the local gateway.
- Invoice analysis extracts searchable PDF text locally and sends only that text to the private model.
- Image and scanned-PDF vision analysis is unavailable until a private vision-capable model and separately tested adapter are installed. No file is forwarded to a hosted service.
- AI output remains untrusted. Authorization, tenant scoping, validation, reconciliation and user confirmation remain application responsibilities.
- The model has no direct database, shell or production write access.

## Production acceptance

A successful app deployment or model-tags endpoint is not proof of inference. Acceptance requires an authenticated prompt returning a non-empty answer labelled `Local LLM`, plus timeout, concurrency, memory and feature regression tests. Railway production variables, service restarts and model changes require explicit operator approval.

## Model lifecycle

Pin the runtime image and model version/digest before production promotion. Stage model upgrades, benchmark quality/latency/memory, retain rollback capability, and do not auto-update production model weights.
