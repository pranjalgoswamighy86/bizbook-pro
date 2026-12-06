# Local LLM — Indian-language response support

## Scope
English remains the default response language. Help & Support lets a user select English, auto-detect, or any of the 22 languages listed in the Constitution of India's Eighth Schedule: Assamese, Bengali, Bodo, Dogri, Gujarati, Hindi, Kannada, Kashmiri, Konkani, Maithili, Malayalam, Manipuri, Marathi, Nepali, Odia, Punjabi, Sanskrit, Santali, Sindhi, Tamil, Telugu and Urdu.

The shared private inference adapter accepts the same response-language policy for both streaming and non-streaming calls. English is selected when callers omit the language. Auto-detect follows the latest user message and falls back to English only when the language is genuinely unclear.

## Data and accounting safety
Language instructions never authorize the model to change accounting, tax, GST, tenant or transaction rules. Product/menu names, GST terms, GSTINs, account codes, invoice identifiers, URLs, JSON keys, enum values and machine-readable identifiers remain unchanged. Structured JSON requests retain their exact schema and data types.

All inference continues through the private local endpoint. Hosted AI providers and automatic external fallback remain disabled.

## Model quality gate
A language selector and prompt policy do not prove that the currently installed model can produce reliable output in every language. Before claiming full language-quality support, benchmark the deployed local model with native-speaker-reviewed prompts and expected answers for each of the 22 languages, including:
- Native-script output and language consistency.
- BizBook navigation, GST/accounting terminology and safe troubleshooting.
- Mixed-language and transliterated input.
- JSON extraction with exact keys and enum values.
- Accuracy, refusal/escalation behaviour, first-token latency, total latency and memory.

Qwen3's published language coverage is broader than the current small-model baseline, but low-resource languages must still pass the per-language acceptance suite. Do not upgrade the production model or expand its Railway volume as part of this code change.

## Deployment constraints
The current Local LLM service is in Railway's production environment despite its service name containing "Staging". The model volume is 5 GB and currently uses approximately 3.42 GB. No model pull, volume resize, variable change, restart or deployment is authorized by this change. Keep the existing model until a separate, isolated benchmark and explicit infrastructure approval are complete.
