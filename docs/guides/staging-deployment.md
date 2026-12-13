# Staging deployment guide

[Documentation index](../README.md)

This describes the staging workflow defined in [Wrangler](../../wrangler.jsonc) and [package scripts](../../package.json). It does not attest that any hosted resource is provisioned.

## Local validation

1. Use the exact reviewed commit in an isolated directory. Install from the lockfile; do not copy production dotenv files or previous build output.
2. Independently verify the staging Neon endpoint, database, schema, and TLS before building. Set `APP_DEPLOYMENT_ENV=staging`, `STAGING_NEON_HOST`, `DATABASE_URL`, and staging `NEXT_PUBLIC_APP_URL` in the isolated process. Catalogue prerendering can read the database. Do not print the connection string.
3. Build, then validate the resulting staging artifact:

   ```sh
   npm ci
   npm run test:focused
   npm run build:worker
   npm run validate:worker
   ```

4. A dry run validates packaging and declared bindings, not hosted buckets, secrets, or actual runtime. Use local preview to check routes without sending email or touching hosted R2.

Use an explicit staging-only Prisma CLI env file for separately approved database work. Keep `DIRECT_URL` out of the Worker. Do not rerun migrations simply to check connectivity.

## Hosted staging activation

- Verify the Cloudflare account and staging Worker. Keep production/custom routes off staging. Check whether repository pushes trigger external previews or builds.
- Verify two private **Standard** R2 buckets: the staging cache bucket declared in Wrangler and independent model storage. Scope the model S3 credential to the staging model bucket only. The cache uses its own Worker binding.
- Configure only the staging Worker settings listed as required in [Wrangler](../../wrangler.jsonc). Enter secret values through the provider or approved secret manager, not Git or chat.
- If Cloudflare requires billing activation or a payment card, stop before creating hosted resources. The account owner must handle that step. A successful local build does not approve hosting or any spend.
- Leave email disabled until a staging-only sender, controlled test recipients, and provider configuration are approved. Do not use production email credentials.
- After approval, deploy only the reviewed staging artifact. Verify runtime schema and synthetic catalogue, admin, tracking, payment, and private storage flows. Record the deployed commit and rollback target.

## Production boundary

A staging preview or green check is not authorization for production. Manage production credentials, database, routes, bindings, and deployment in a separate review.
