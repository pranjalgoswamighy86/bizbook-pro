# Local LLM — Indian-language response support

## Scope
English remains the default response language. Help & Support lets a user select English, auto-detect, or any of the 22 languages listed in the Constitution of India's Eighth Schedule: Assamese, Bengali, Bodo, Dogri, Gujarati, Hindi, Kannada, Kashmiri, Konkani, Maithili, Malayalam, Manipuri, Marathi, Nepali, Odia, Punjabi, Sanskrit, Santali, Sindhi, Tamil, Telugu and Urdu.

The shared private inference adapter accepts the same response-language policy for both streaming and non-streaming calls. English is selected when callers omit the language. Auto-detect follows the latest user message and falls back to English only when the language is genuinely unclear.

## Data and accounting safety
Language instructions never authorize the model to change accounting, tax, GST, tenant or transaction rules. Product/menu names, GST terms, GSTINs, account codes, invoice identifiers, URLs, JSON keys, enum values and machine-readable identifiers remain unchanged. Structured JSON requests retain their exact schema and data types.

All inference continues through the private local endpoint. Hosted AI providers and automatic external fallback remain disabled.

## Model quality gate
A language selector and prompt policy do not prove that the currently installed model can produce reliable output in every language. Qwen3 advertises broad multilingual coverage, but the live small model has not been identified or benchmarked across the full set of 22 languages.

For dependable coverage of all 22 scheduled languages, evaluate a separate private Indic translation component alongside the reasoning model. AI4Bharat's IndicTrans2 documents translation support for all 22 languages and multiple scripts; its project also documents weaker generalization for some low-resource language/script combinations, including Manipuri, Santali and Sindhi in Devanagari. Its current model cards point users to Indic-Translate as a newer alternative. Treat these as candidates for an isolated benchmark, not an already installed or approved production dependency. See https://github.com/AI4Bharat/IndicTrans2 and https://models.ai4bharat.org/.

Recommended architecture: keep BizBook reasoning and retrieval in the private Local LLM; for Help & Support, optionally translate the user's natural-language question into the model's strongest reasoning language and translate the answer back through a separate private translation service. Preserve the original user message, and never translate or alter numeric values, GSTINs, HSN/SAC codes, account codes, invoice references, JSON keys, enums or machine-readable data. Structured imports must remain schema-driven rather than being blindly translated.

Before claiming full language-quality support, benchmark the deployed local model and any translation layer with native-speaker-reviewed prompts and expected answers for each of the 22 languages, including:
- Native-script output and language consistency.
- BizBook navigation, GST/accounting terminology and safe troubleshooting.
- Mixed-language and transliterated input.
- JSON extraction with exact keys and enum values.
- Accuracy, refusal/escalation behaviour, first-token latency, total latency and memory.

Qwen3's published language coverage is broader than the current small-model baseline, but low-resource languages must still pass the per-language acceptance suite. Do not upgrade the production model or expand its Railway volume as part of this code change.

## Deployment constraints
The current Local LLM service is in Railway's production environment despite its service name containing "Staging". The model volume is 5 GB and currently uses approximately 3.42 GB. No model pull, volume resize, variable change, restart or deployment is authorized by this change. Keep the existing model until a separate, isolated benchmark and explicit infrastructure approval are complete.
