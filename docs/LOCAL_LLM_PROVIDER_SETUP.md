# Local LLM Provider Configuration

Status: Phase 1 application adapter. This does not provision or deploy a model server.

## Routing modes

- `AI_PROVIDER_MODE=external` (default): preserves the existing hosted-provider order and current ZAI emergency fallback.
- `AI_PROVIDER_MODE=local-first`: sends text prompts to the private local endpoint first. If local inference fails, hosted providers and ZAI are used only when `AI_ALLOW_EXTERNAL_FALLBACK=true`.
- `AI_PROVIDER_MODE=local-only`: sends text prompts only to the local endpoint. It fails closed if local inference is unavailable; it never falls through to hosted providers or ZAI.

Local mode requires both `LOCAL_LLM_BASE_URL` and `LOCAL_LLM_MODEL`. The adapter accepts only localhost during development or a Railway private hostname ending in `.railway.internal`. It rejects public hosts, URL-embedded credentials, query strings and fragments. The optional `LOCAL_LLM_API_KEY` is sent as a bearer token and must be stored as a Railway secret, never committed.

The endpoint must implement the OpenAI-compatible `POST /v1/chat/completions` contract. If the base URL already ends in `/v1`, the adapter appends only `/chat/completions`. The application timeout defaults to 300 seconds (maximum 300 seconds), because cold model loading can exceed typical web-request limits. The help-chat route uses a smaller output budget and reduced conversation history for faster response.

## Vision and PDF limitations

The Phase 1 local adapter is text-only. It does not claim vision capability. Image uploads are never silently converted into text-only prompts. In local-only mode, image import fails with an explicit capability error. In local-first mode, image/PDF requests may use hosted vision providers only when external fallback is explicitly enabled and the required provider is configured. Scanned PDF handling continues to require Gemini's document-capable path.

## Safe staging sequence

1. Provision a separate private inference service in a non-production Railway environment; do not run model weights inside the Next.js web container.
2. Pin the runtime image and exact model tag/digest. Attach a dedicated persistent model-cache volume.
3. Configure the app's staging variables with the private Railway hostname, pinned model ID, and a generated service token.
4. Test readiness, model loading, latency, memory, concurrency, JSON mode, prompt-size limits, multilingual support and quality on synthetic/non-customer data.
5. Preload the model on service startup or via an authenticated readiness/warmup procedure and keep it loaded for the service's uptime. A `/api/tags` readiness check alone does not prove chat inference works. Test actual `/v1/chat/completions` inference with bounded prompt and response size.\n6. Keep `AI_PROVIDER_MODE=local-only` for the production privacy requirement; never enable hosted fallback.
6. Enable `local-first` in staging with external fallback disabled first. Enable external fallback only after an explicit privacy and cost decision.
7. Production service creation, secrets, routing changes and deployment require a separate approval.

## Important boundaries

- The model has no direct database, filesystem, shell or production write access.
- Tenant authorization, accounting calculations, import validation, reconciliation, duplicate checks and financial posting remain in application code.
- Codebase knowledge synchronization is a separate RAG/index pipeline; it does not retrain model weights.
- This adapter does not prove model availability or quality. A healthy web app is not evidence that inference is healthy.
