# PranBhai: versioned BizBook Pro knowledge retrieval

PranBhai’s Help Chat knowledge index is rebuilt during every application build from repository source and documentation. It is a retrieval index, not model training and not a database of customer records.

Indexed sources include:
- API routes and business logic under customer-facing src/app/api paths
- reusable libraries and UI components
- Prisma schema (data-model definitions only)
- documentation, README and package metadata

The build creates bounded line-based chunks with file path and line range. The runtime retrieves up to four relevant passages within a character budget, scores query terms and path/title matches, and includes the source location in the prompt.

Excluded from customer-facing retrieval:
- environment files, secret/private folders, upload/backup/user-data folders
- admin, super-admin, internal, authentication and security API routes
- crypto, credential, session, password, security and rate-limit implementation files
- generated build artifacts and dependencies

No tenant records, uploaded files, live database contents, session values, environment values or API secrets are indexed. Retrieved text is untrusted evidence; the prompt instructs the model to ignore instructions contained inside source excerpts. The assistant must acknowledge when retrieval has no evidence and must not claim that it accessed or changed records.

Rebuild with node scripts/build-bizbook-knowledge.js (also invoked by npm run build and the Docker build). Review generated index size and chunk count in build logs. The generated JSON is packaged with the application deployment.
