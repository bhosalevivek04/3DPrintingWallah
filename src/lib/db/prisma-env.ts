import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export interface LoadPrismaEnvOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface LoadPrismaEnvResult {
  mode: "explicit" | "default";
  envFile?: string;
  url: string;
}

const FALLBACK_PLACEHOLDER_URL =
  "postgresql://placeholder:placeholder@localhost:5432/newtronlabs";

function validPostgresUrl(value: string | undefined): string | undefined {
  const url = value?.trim();
  if (!url || !/^postgres(?:ql)?:\/\//i.test(url) || /\s/.test(url)) {
    return undefined;
  }

  try {
    return new URL(url).hostname ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An explicit file is the sole source of Prisma CLI database URLs.
 * Default development loading applies only when PRISMA_ENV_FILE is unset.
 */
export function loadPrismaEnv(
  options: LoadPrismaEnvOptions = {}
): LoadPrismaEnvResult {
  const cwd = options.cwd ?? process.cwd();
  const targetEnv = options.env ?? process.env;
  const requestedFile = targetEnv.PRISMA_ENV_FILE?.trim();

  if (requestedFile !== undefined) {
    // Clear both keys even if loading fails so later readers cannot use stale URLs.
    delete targetEnv.DIRECT_URL;
    delete targetEnv.DATABASE_URL;

    if (!requestedFile) {
      throw new Error("PRISMA_ENV_FILE must specify a file.");
    }

    const resolvedPath = path.resolve(cwd, requestedFile);
    let contents: Buffer;
    try {
      if (!fs.statSync(resolvedPath).isFile()) {
        throw new Error();
      }
      contents = fs.readFileSync(resolvedPath);
    } catch {
      throw new Error("PRISMA_ENV_FILE must point to a readable regular file.");
    }

    const parsed = dotenv.parse(contents);
    const directUrl = validPostgresUrl(parsed.DIRECT_URL);
    const databaseUrl = validPostgresUrl(parsed.DATABASE_URL);
    const selectedUrl = directUrl ?? databaseUrl;

    if (!selectedUrl) {
      throw new Error(
        "PRISMA_ENV_FILE must define a valid PostgreSQL DIRECT_URL or DATABASE_URL."
      );
    }

    if (directUrl) targetEnv.DIRECT_URL = directUrl;
    if (databaseUrl) targetEnv.DATABASE_URL = databaseUrl;

    return {
      mode: "explicit",
      envFile: resolvedPath,
      url: selectedUrl,
    };
  }

  dotenv.config({
    path: path.resolve(cwd, ".env.local"),
    processEnv: targetEnv,
    quiet: true,
  });
  dotenv.config({
    path: path.resolve(cwd, ".env"),
    processEnv: targetEnv,
    quiet: true,
  });

  return {
    mode: "default",
    url:
      targetEnv.DIRECT_URL?.trim() ||
      targetEnv.DATABASE_URL?.trim() ||
      FALLBACK_PLACEHOLDER_URL,
  };
}
