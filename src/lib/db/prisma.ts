import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "@prisma/client";
import { resolvePrismaRuntimeOptions } from "./prisma-runtime-config";

/**
 * Global singleton for Prisma Client with Neon Serverless WebSocket adapter.
 * Optimized for both Cloudflare Workers edge runtime and Node.js.
 * Returns null when DATABASE_URL is unconfigured; repository providers then fail closed.
 */

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient | null;
};

function createPrismaClient(customUrl?: string): PrismaClient | null {
  const connectionString = customUrl || process.env.DATABASE_URL;

  // Repository providers translate a missing client into a sanitized configuration error.
  if (!connectionString) {
    return null;
  }

  try {
    // Prisma 7 Neon adapter takes { connectionString } directly
    const adapter = new PrismaNeon(
      { connectionString },
      resolvePrismaRuntimeOptions(connectionString, {
        deployment: process.env.APP_DEPLOYMENT_ENV,
        expectedStagingHost: process.env.STAGING_NEON_HOST,
      }),
    );

    return new PrismaClient({
      adapter: adapter as never,
      log: process.env.NODE_ENV === "development" ? ["error"] : ["error"],
    });
  } catch {
    // Do not log adapter errors: they may include connection configuration details.
    return null;
  }
}

export function createPrismaClientWithUrl(connectionString: string): PrismaClient {
  const adapter = new PrismaNeon(
    { connectionString },
    resolvePrismaRuntimeOptions(connectionString, {
      deployment: process.env.APP_DEPLOYMENT_ENV,
      expectedStagingHost: process.env.STAGING_NEON_HOST,
    }),
  );
  return new PrismaClient({
    adapter: adapter as never,
    log: ["error"],
  });
}

export function getPrismaClient(): PrismaClient | null {
  if (globalForPrisma.prisma !== undefined) {
    return globalForPrisma.prisma;
  }
  globalForPrisma.prisma = createPrismaClient();
  return globalForPrisma.prisma;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getPrismaClient();
    if (!client) {
      throw new Error("DATABASE_URL is not configured. Prisma Client cannot execute queries.");
    }
    const value: unknown = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export async function checkDatabaseConnection(): Promise<{
  isConnected: boolean;
  latencyMs?: number;
  message: string;
}> {
  const client = getPrismaClient();
  if (!process.env.DATABASE_URL || !client) {
    return {
      isConnected: false,
      message: "Database configuration is missing or invalid.",
    };
  }

  const start = performance.now();
  try {
    // Basic ping query to verify connectivity
    await client.$queryRaw`SELECT 1 as ping`;
    const latencyMs = Math.round(performance.now() - start);
    return {
      isConnected: true,
      latencyMs,
      message: `Successfully connected to Neon PostgreSQL (${latencyMs}ms latency).`,
    };
  } catch {
    const latencyMs = Math.round(performance.now() - start);
    return {
      isConnected: false,
      latencyMs,
      message: "Database connectivity check failed.",
    };
  }
}
