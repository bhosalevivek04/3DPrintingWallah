interface RuntimeContext {
  deployment?: string;
  expectedStagingHost?: string;
}

const isNeonHost = (value: string) => /^ep-[a-z0-9-]+(\.[a-z0-9-]+)*\.neon\.tech$/i.test(value);
const normalizeNeonHost = (value: string) => value.toLowerCase().replace(/-pooler(?=\.)/, "");

export function resolvePrismaRuntimeOptions(
  connectionString: string,
  { deployment, expectedStagingHost }: RuntimeContext,
): { schema: string } | undefined {
  if (deployment !== "staging") return undefined;

  const expectedHost = expectedStagingHost?.trim();
  if (!expectedHost || !isNeonHost(expectedHost)) {
    throw new Error("The staging Neon endpoint is missing or invalid.");
  }

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("The staging database URL is invalid.");
  }

  const schemas = url.searchParams.getAll("schema");
  const sslModes = url.searchParams.getAll("sslmode");
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !isNeonHost(url.hostname) ||
    normalizeNeonHost(url.hostname) !== normalizeNeonHost(expectedHost) ||
    (url.port !== "" && url.port !== "5432") ||
    url.pathname !== "/neondb" ||
    schemas.length !== 1 ||
    schemas[0] !== "staging_app" ||
    sslModes.length !== 1 ||
    !["require", "verify-ca", "verify-full"].includes(sslModes[0])
  ) {
    throw new Error("The staging database URL does not match the staging endpoint, schema, and TLS requirements.");
  }

  return { schema: "staging_app" };
}
