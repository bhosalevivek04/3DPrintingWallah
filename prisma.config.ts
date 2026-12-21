import { defineConfig } from "prisma/config";
import { loadPrismaEnv } from "./src/lib/db/prisma-env";

const prismaEnv = loadPrismaEnv();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: prismaEnv.url,
  },
});
