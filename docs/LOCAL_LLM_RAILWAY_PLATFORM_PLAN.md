# BizBook Pro Local LLM Platform

Status: local-only AI gateway implemented. Visual image input is supported by the application adapter behind an explicit vision-model setting; production vision inference remains disabled until the matching model is installed and configured.

## Runtime configuration

- `AI_PROVIDER_MODE=local-only` is the only accepted mode and the default.
- `LOCAL_LLM_BASE_URL` is a private Railway service URL, e.g. `http://local-llm.railway.internal:11434`.
- `LOCAL_LLM_MODEL` is the configured text model.
- `LOCAL_LLM_VISION_MODEL` is the separately installed Ollama vision model used only for image requests.
- `LOCAL_LLM_TIMEOUT_MS` is bounded to 15–300 seconds (default 180 seconds).
- `LOCAL_LLM_API_KEY` is an optional private inference credential.

Public inference URLs, embedded URL credentials, hosted-provider modes and fallback are rejected. Gemini, OpenAI, DeepSeek, Anthropic and ZAI integrations are not used.

## Visual analyzer

- The AI Smart Import UI accepts PNG, JPEG and WebP images.
- The server validates the inline data URL, MIME type, actual file signature and a 1 MB byte limit before inference.
- Image prompts are sent to Ollama's private OpenAI-compatible `/v1/chat/completions` endpoint as text plus a base64 `image_url` content part.
- Image requests use `LOCAL_LLM_VISION_MODEL`; text requests continue to use `LOCAL_LLM_MODEL`.
- No image URL is fetched, no public URL is accepted, and no file is forwarded to a hosted AI provider.
- Recommended initial model for the current 4-vCPU / 8-GB service: `qwen3-vl:2b-instruct` (approximately 1.9 GB). Ollama must be at least 0.12.7 for Qwen3-VL. Benchmark OCR quality, latency, RAM and disk usage before promoting it.
- GIF and BMP uploads remain unsupported. Scanned PDFs remain explicitly rejected until a private PDF page-rendering pipeline is implemented and tested; the app must not send PDF bytes as if they were an image.

## Capabilities and limitations

- Help & Support, AI Smart Search, valuation commentary and text/spreadsheet extraction share the local gateway.
- Searchable PDFs are parsed locally and only extracted text is sent to the private model.
- Image understanding is enabled only when a vision model is installed and `LOCAL_LLM_VISION_MODEL` is configured.
- AI output remains untrusted. Authorization, tenant scoping, validation, reconciliation and user confirmation remain application responsibilities.
- The model has no direct database, shell or production write access.

## Production acceptance

A successful app deployment or Ollama tags endpoint is not proof of visual inference. Acceptance requires an authenticated image prompt returning a non-empty answer labelled `Local LLM`, plus invalid-image, MIME-spoofing, payload-size, timeout, concurrency and feature regression tests. Verify that the model is actually installed and that requests remain on the private Railway network. Railway production variables, service restarts and model changes require explicit operator approval.

## Model lifecycle

Pin the Ollama runtime image and model digest before production promotion. Stage model upgrades, benchmark quality/latency/memory, retain rollback capability, and do not auto-update production model weights. Do not assume that an image adapter is active merely because the app code is deployed.
