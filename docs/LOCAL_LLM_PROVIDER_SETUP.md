# PranBhai Local AI Assistant Configuration

Status: Phase 1 application adapter. This does not provision or deploy a model server.

## Routing modes

- `AI_PROVIDER_MODE=local-only` is the only supported mode. All AI requests are routed to the private PranBhai assistant; hosted providers and automatic fallback are removed and disabled.

PranBhai local mode requires both `LOCAL_LLM_BASE_URL` and `LOCAL_LLM_MODEL`. The adapter accepts only localhost during development or a Railway private hostname ending in `.railway.internal`. It rejects public hosts, URL-embedded credentials, query strings and fragments. The optional `LOCAL_LLM_API_KEY` is sent as a bearer token and must be stored as a Railway secret, never committed.

The endpoint must implement the chat-completions-compatible `POST /v1/chat/completions` contract. If the base URL already ends in `/v1`, the adapter appends only `/chat/completions`. The application timeout defaults to 90 seconds and is capped at 120 seconds by the adapter. Streaming requests also have a separate idle timeout, capped at 30 seconds; the Help & Support chat route currently uses the 120-second total and 30-second idle limits. These bounds prevent callers from disabling the watchdog while allowing more time for cold model loading.

## Vision and PDF limitations

The local adapter now supports PNG, JPEG and WebP image inputs through the private vision chat-completions endpoint. Image requests require `LOCAL_LLM_VISION_MODEL` to name an installed vision-capable local model; text requests continue to use `LOCAL_LLM_MODEL`. There is no hosted-provider fallback and no public image URL fetching. Image MIME types, binary signatures and payload size are validated before inference. GIF/BMP remain unsupported. Scanned PDFs remain unsupported until a private page-rendering and OCR pipeline is implemented; do not send PDF bytes to the image endpoint.

## Safe staging sequence

1. Provision a separate private inference service in a non-production Railway environment; do not run model weights inside the Next.js web container.
2. Pin the runtime image and exact model tag/digest. Attach a dedicated persistent model-cache volume.
3. Configure the app's staging variables with the private Railway hostname, pinned model ID, and a generated service token.
4. Test readiness, model loading, latency, memory, concurrency, JSON mode, prompt-size limits, multilingual support and quality on synthetic/non-customer data.
5. Preload the model on service startup or via an authenticated readiness/warmup procedure and keep it loaded for the service's uptime. A `/api/tags` readiness check alone does not prove chat inference works. Test actual `/v1/chat/completions` inference with bounded prompt and response size.
6. Keep `AI_PROVIDER_MODE=local-only` for the production privacy requirement; never enable hosted fallback.
7. Production service creation, secrets, routing changes and deployment require a separate approval.

## Important boundaries

- The model has no direct database, filesystem, shell or production write access.
- Tenant authorization, accounting calculations, import validation, reconciliation, duplicate checks and financial posting remain in application code.
- Codebase knowledge synchronization is a separate RAG/index pipeline; it does not retrain model weights.
- This adapter does not prove model availability or quality. A healthy web app is not evidence that inference is healthy.
