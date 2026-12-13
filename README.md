# 3D Printing Wallah

A Next.js storefront and admin workspace for product orders and custom 3D-print requests. The project uses React, TypeScript, Tailwind CSS, Prisma with Neon PostgreSQL, and OpenNext on Cloudflare Workers.

## Start here

- [Documentation index](docs/README.md): current guides and historical records.
- [Coding standards](docs/guides/coding-standards.md): structure, security boundaries, and review checks.
- [Staging deployment](docs/guides/staging-deployment.md): isolated validation and hosted activation gates.

## Local development

Use Node.js 22 and the checked-in npm lockfile.

```sh
npm ci
npm run dev
```

The development server is at `http://localhost:3000`. Database-backed features need a development database. For a local storefront prototype, explicitly set `USE_MOCK_DATA=true` in development only. Do not copy production credentials into local files.

Before opening a review:

```sh
npm run lint
npx tsc --noEmit --incremental false
npm run test:focused
```

The production-style build can read catalogue data during prerendering. For staging, follow the [isolated build guide](docs/guides/staging-deployment.md#local-validation).

## Project map

| Path | Responsibility |
| --- | --- |
| [src/app](src/app) | Storefront, admin pages, and App Router endpoints |
| [src/components](src/components) | Shared and feature-specific UI |
| [src/lib](src/lib) | Auth, validation, repositories, storage, and other server boundaries |
| [src/services](src/services) | Service interfaces and implementations |
| [prisma](prisma) | Schema and migrations |
| [docs](docs) | Current guidance and historical reference |
