/**
 * @typedef {{ NODE_ENV?: string, DATABASE_URL?: string, USE_MOCK_DATA?: string }} PersistenceEnvironment
 * @typedef {"database" | "mock"} PersistenceMode
 */

export class PersistenceConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "PersistenceConfigurationError";
  }
}

/** @param {string | undefined} value */
export function isValidDatabaseUrl(value) {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      Boolean(parsed.hostname) &&
      parsed.pathname.length > 1
    );
  } catch {
    return false;
  }
}

/** @param {PersistenceEnvironment} environment @returns {PersistenceMode} */
export function resolvePersistenceMode(environment) {
  const nodeEnv = environment.NODE_ENV;
  const mockFlag = environment.USE_MOCK_DATA;
  const isProduction = nodeEnv === "production";
  const databaseConfigured = isValidDatabaseUrl(environment.DATABASE_URL);

  if (mockFlag && mockFlag !== "true" && mockFlag !== "false") {
    throw new PersistenceConfigurationError(
      "USE_MOCK_DATA must be set to either true or false."
    );
  }

  if (isProduction) {
    if (mockFlag === "true") {
      throw new PersistenceConfigurationError(
        "Mock persistence is prohibited in production."
      );
    }
    if (!databaseConfigured) {
      throw new PersistenceConfigurationError(
        "Production database configuration is missing or invalid."
      );
    }
    return "database";
  }

  if (nodeEnv === "test") return "mock";
  if (mockFlag === "true") return "mock";
  if (databaseConfigured) return "database";

  throw new PersistenceConfigurationError(
    "Database configuration is missing or invalid. Enable USE_MOCK_DATA=true only for local development."
  );
}

/** Browser-side protection for legacy mock services and localStorage workflows. */
export function assertMockPersistenceAllowed() {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "This workflow is unavailable because it does not use production database persistence."
    );
  }
}

/** @template {object} T @param {T} service @returns {T} */
export function guardMockService(service) {
  return new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args) => {
        assertMockPersistenceAllowed();
        return value.apply(target, args);
      };
    },
  });
}
