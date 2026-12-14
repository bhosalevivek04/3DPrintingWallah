# Coding standards

[Documentation index](../README.md)

## Structure and style

- Put pages, layouts, and HTTP endpoints under [src/app](../../src/app). Use server components by default; add a client boundary for browser APIs, state, or interaction.
- Reuse shared primitives and [design tokens](../../src/app/globals.css). In the PR, note which existing pieces you reused and which implementations became obsolete. Preserve keyboard navigation, visible focus, labels, contrast, and reduced-motion behavior.
- Follow existing TypeScript conventions and `@/` imports. Keep route handlers narrow: validate input, enforce permissions, delegate to a handler or repository, and return the expected response. Avoid `any` and do not bypass a boundary to make a test pass.
- Keep admin authorization server-side. Return only the customer data a request needs. Do not put tokens, full connection strings, or private object URLs in errors, logs, or docs.
- Keep migrations aligned with the [Prisma schema](../../prisma/schema.prisma). Use explicit environment selection and synthetic data in tests. Production persistence must fail closed instead of falling back to mocks.

## Checks before review

```sh
npm ci
npm run lint
npx tsc --noEmit --incremental false
npm run test:focused
```

For a single group, run `node scripts/run-focused-tests.mjs <group>` with `security`, `orders`, `admin`, or `storage`. See the [runner](../../scripts/run-focused-tests.mjs) for the current list. Mock provider I/O in unit tests. For Worker changes, use the [isolated build and dry run](staging-deployment.md#local-validation), not a live deploy.

Keep commits focused. Exclude env files, credentials, build artifacts, private reports, and unrelated edits. Update current docs when behavior changes and label superseded guidance as historical.
