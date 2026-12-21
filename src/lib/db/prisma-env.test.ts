import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { loadPrismaEnv } from "./prisma-env";

const SELECTED_FILE = ".env.selected";
const DATABASE_URL = "postgresql://fixture:fixture@pool.example.invalid/app";
const DIRECT_URL = "postgres://fixture:fixture@direct.example.invalid/app";
const INHERITED_URL = "postgresql://fixture:fixture@inherited.example.invalid/app";

function makeTempWorkspace(t: TestContext, files: Record<string, string> = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "nwl-prisma-env-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

  for (const [name, contents] of Object.entries(files)) {
    fs.writeFileSync(path.join(cwd, name), contents);
  }

  return cwd;
}

function explicitEnv(requestedFile = SELECTED_FILE) {
  return {
    PRISMA_ENV_FILE: requestedFile,
    DATABASE_URL: INHERITED_URL,
    DIRECT_URL: INHERITED_URL,
    APP_SETTING: "inherited",
  };
}

test("a selected DATABASE_URL cannot be overridden by inherited DIRECT_URL", (t) => {
  const cwd = makeTempWorkspace(t, {
    [SELECTED_FILE]: `DATABASE_URL=${DATABASE_URL}\n`,
    ".env.local": `DIRECT_URL=${DIRECT_URL}\n`,
    ".env": `DIRECT_URL=${DIRECT_URL}\n`,
  });
  const env = explicitEnv();

  assert.deepEqual(loadPrismaEnv({ cwd, env }), {
    mode: "explicit",
    envFile: path.join(cwd, SELECTED_FILE),
    url: DATABASE_URL,
  });
  assert.equal(env.DATABASE_URL, DATABASE_URL);
  assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
});

test("a selected DIRECT_URL clears inherited DATABASE_URL", (t) => {
  const cwd = makeTempWorkspace(t, {
    [SELECTED_FILE]: `DIRECT_URL=${DIRECT_URL}\n`,
  });
  const env = explicitEnv();

  assert.equal(loadPrismaEnv({ cwd, env }).url, DIRECT_URL);
  assert.equal(env.DIRECT_URL, DIRECT_URL);
  assert.equal(Object.hasOwn(env, "DATABASE_URL"), false);
});

test("DIRECT_URL takes priority when both selected URLs are valid", (t) => {
  const cwd = makeTempWorkspace(t, {
    [SELECTED_FILE]: `DIRECT_URL=${DIRECT_URL}\nDATABASE_URL=${DATABASE_URL}\n`,
  });
  const env = explicitEnv(path.join(cwd, SELECTED_FILE));

  assert.equal(loadPrismaEnv({ cwd, env }).url, DIRECT_URL);
  assert.equal(env.DIRECT_URL, DIRECT_URL);
  assert.equal(env.DATABASE_URL, DATABASE_URL);
});

test("an invalid DIRECT_URL is removed and the selected DATABASE_URL is used", (t) => {
  const cwd = makeTempWorkspace(t, {
    [SELECTED_FILE]: `DIRECT_URL=https://fixture.example.invalid\nDATABASE_URL="  ${DATABASE_URL}  "\n`,
  });
  const env = explicitEnv();

  assert.equal(loadPrismaEnv({ cwd, env }).url, DATABASE_URL);
  assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
  assert.equal(env.DATABASE_URL, DATABASE_URL);
});

const invalidFiles = [
  ["neither URL", "APP_SETTING=from-file\n"],
  ["blank URLs", 'DIRECT_URL=""\nDATABASE_URL="   "\n'],
  ["malformed URLs", "DIRECT_URL=postgresql://\nDATABASE_URL=not-a-url\n"],
] as const;

for (const [description, contents] of invalidFiles) {
  test(`a selected file with ${description} fails without falling back`, (t) => {
    const cwd = makeTempWorkspace(t, {
      [SELECTED_FILE]: contents,
      ".env.local": `DIRECT_URL=${DIRECT_URL}\n`,
      ".env": `DATABASE_URL=${DATABASE_URL}\n`,
    });
    const env = explicitEnv();

    assert.throws(() => loadPrismaEnv({ cwd, env }), {
      message: "PRISMA_ENV_FILE must define a valid PostgreSQL DIRECT_URL or DATABASE_URL.",
    });
    assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
    assert.equal(Object.hasOwn(env, "DATABASE_URL"), false);
    assert.equal(env.APP_SETTING, "inherited");
  });
}

test("a missing selected file fails with a sanitized error and no fallback", (t) => {
  const cwd = makeTempWorkspace(t, {
    ".env.local": `DIRECT_URL=${DIRECT_URL}\n`,
    ".env": `DATABASE_URL=${DATABASE_URL}\n`,
  });
  const env = explicitEnv("private-name.env");

  assert.throws(() => loadPrismaEnv({ cwd, env }), {
    message: "PRISMA_ENV_FILE must point to a readable regular file.",
  });
  assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
  assert.equal(Object.hasOwn(env, "DATABASE_URL"), false);
});

test("a selected directory is rejected", (t) => {
  const cwd = makeTempWorkspace(t);
  const env = explicitEnv(".");

  assert.throws(() => loadPrismaEnv({ cwd, env }), {
    message: "PRISMA_ENV_FILE must point to a readable regular file.",
  });
  assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
  assert.equal(Object.hasOwn(env, "DATABASE_URL"), false);
});

test("a blank explicit selector cannot activate default loading", (t) => {
  const cwd = makeTempWorkspace(t, {
    ".env.local": `DIRECT_URL=${DIRECT_URL}\n`,
  });
  const env = explicitEnv("   ");

  assert.throws(() => loadPrismaEnv({ cwd, env }), {
    message: "PRISMA_ENV_FILE must specify a file.",
  });
  assert.equal(Object.hasOwn(env, "DIRECT_URL"), false);
  assert.equal(Object.hasOwn(env, "DATABASE_URL"), false);
});

test("explicit mode preserves unrelated environment variables", (t) => {
  const cwd = makeTempWorkspace(t, {
    [SELECTED_FILE]: `DIRECT_URL=${DIRECT_URL}\nAPP_SETTING=from-file\nFILE_ONLY=ignored\n`,
  });
  const env = { ...explicitEnv(), OTHER_SETTING: "keep" };

  loadPrismaEnv({ cwd, env });
  assert.deepEqual(env, {
    PRISMA_ENV_FILE: SELECTED_FILE,
    DIRECT_URL,
    APP_SETTING: "inherited",
    OTHER_SETTING: "keep",
  });
});

test("default mode preserves process, .env.local, and .env precedence", (t) => {
  const cwd = makeTempWorkspace(t, {
    ".env.local": `DIRECT_URL=${DIRECT_URL}\nAPP_SETTING=local\n`,
    ".env": `DIRECT_URL=${INHERITED_URL}\nDATABASE_URL=${DATABASE_URL}\nAPP_SETTING=default\n`,
  });
  const env: Record<string, string | undefined> = {};

  assert.deepEqual(loadPrismaEnv({ cwd, env }), {
    mode: "default",
    url: DIRECT_URL,
  });
  assert.deepEqual(env, { DIRECT_URL, DATABASE_URL, APP_SETTING: "local" });
  assert.equal(loadPrismaEnv({ cwd, env: { DIRECT_URL: INHERITED_URL } }).url, INHERITED_URL);
});

test("default mode retains the placeholder when no URLs are configured", (t) => {
  const cwd = makeTempWorkspace(t);

  assert.match(loadPrismaEnv({ cwd, env: {} }).url, /^postgresql:\/\/placeholder:/);
});
