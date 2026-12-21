# Architecture overview

[Documentation index](../README.md)

- **Web:** The [App Router](../../src/app) separates storefront, admin, and HTTP endpoints. [Shared components](../../src/components) reuse [design tokens](../../src/app/globals.css).
- **Server boundaries:** [Validation](../../src/lib/validations) parses inputs, [auth](../../src/lib/auth) enforces permissions, and [repositories](../../src/lib/repositories) mediate persistence. Keep provider access on the server.
- **Database:** The [Prisma schema](../../prisma/schema.prisma) and [migrations](../../prisma/migrations) define the data model. [CLI configuration](../../prisma.config.ts) is separate from the [Worker database client](../../src/lib/db/prisma.ts). The staging client rejects an unexpected database endpoint or schema.
- **Worker:** [OpenNext](../../open-next.config.ts) builds the Worker artifact. [Wrangler](../../wrangler.jsonc) declares separate staging cache bindings and Durable Objects.
- **Storage:** The [private model adapter](../../src/services/storage-adapter.ts) uses separate R2-compatible credentials. Do not make model objects public.
- **Tracking:** [Tracking handlers](../../src/lib/tracking) validate reference and email, then return limited customer data. In-process throttles are not a substitute for edge-wide production abuse controls.

See the [staging deployment guide](../guides/staging-deployment.md) for environment and release boundaries.
