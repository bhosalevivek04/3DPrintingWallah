import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { listAdminPrinters, saveAdminPrinter } from "@/lib/admin/printer-handlers";
import { ADMIN_SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth/session";
import type { AdminRole } from "@/lib/auth/permissions";
import type { AdminAuthStore } from "@/lib/repositories/admin-auth-repository";
import { RepositoryError } from "@/lib/repositories/mappers";
import type { WorkshopPrinterStore } from "@/lib/repositories/workshop-printer-repository";
import { parsePrinterInput, parsePrinterVersion } from "@/lib/validations/workshop-printer-schema";
import type { PrinterInput, WorkshopPrinter } from "@/types/workshop-printer";

const secretOverride = "synthetic-admin-printer-test-key";
const origin = "http://localhost:3000";
const eta = "2026-12-14T12:00:00.000Z";
const available = { name: " Bench 1 ", model: " Printer A ", status: "AVAILABLE" as const };
const printing = { ...available, status: "PRINTING" as const, currentJob: " Fixture bracket ", availableAt: eta };

function request(method = "GET", token?: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/admin/printers`, {
    method,
    headers: {
      ...(token ? { cookie: `${ADMIN_SESSION_COOKIE_NAME}=${token}` } : {}),
      origin: requestOrigin,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function harness(role: AdminRole) {
  const adminId = "admin-fixture";
  const signed = await signSessionToken(adminId, { secretOverride });
  const authStoreOverride = {
    findSessionByTokenHash: async (hash: string) => hash !== signed.tokenHash ? null : ({
      user: { id: adminId, email: "workshop@example.test", name: "Workshop", role, isActive: true, createdAt: Date.now(), updatedAt: Date.now() },
      session: { id: "session-fixture", adminId, revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), expiresAt: new Date(Date.now() + 60_000) },
      passwordUpdatedAt: null,
    }),
  } satisfies Pick<AdminAuthStore, "findSessionByTokenHash">;

  const entries = new Map<string, WorkshopPrinter>();
  let accessCount = 0;
  const printers: WorkshopPrinterStore = {
    async list() {
      accessCount++;
      return [...entries.values()];
    },
    async create(input, actor) {
      accessCount++;
      assert.equal(actor, adminId);
      if ([...entries.values()].some((printer) => printer.name === input.name)) {
        throw new RepositoryError("A printer with that name already exists.", "CONFLICT");
      }
      const printer = { ...input, id: "fixture1", version: 1, updatedAt: eta };
      entries.set(printer.id, printer);
      return printer;
    },
    async update(id: string, input: PrinterInput, version: number, actor: string) {
      accessCount++;
      assert.equal(actor, adminId);
      const current = entries.get(id);
      if (!current) throw new RepositoryError("Printer not found.", "NOT_FOUND");
      if (current.version !== version) throw new RepositoryError("Refresh the list.", "CONFLICT");
      const printer = { ...input, id, version: version + 1, updatedAt: eta };
      entries.set(id, printer);
      return printer;
    },
  };
  return { token: signed.token, deps: { printers, authOptions: { secretOverride, authStoreOverride: authStoreOverride as AdminAuthStore } }, getAccessCount: () => accessCount };
}

test("printer input normalizes fields and represents unknown availability explicitly", () => {
  assert.deepEqual(parsePrinterInput(available), {
    name: "Bench 1", model: "Printer A", status: "AVAILABLE", currentJob: null, availableAt: null, notes: null,
  });
  assert.equal(parsePrinterInput(printing).currentJob, "Fixture bracket");
  assert.equal(parsePrinterInput({ ...available, status: "MAINTENANCE", notes: "Inspect the fan" }).availableAt, null);
  assert.equal(parsePrinterInput({ ...available, status: "OFFLINE" }).status, "OFFLINE");
});

test("printer input rejects impossible states, malformed ETAs, invalid sizes, and absent versions", () => {
  for (const input of [
    null,
    [],
    { ...available, status: "__proto__" },
    { ...available, name: " " },
    { ...available, model: "x".repeat(121) },
    { ...available, availableAt: eta },
    { ...available, currentJob: "Test" },
    { ...available, status: "MAINTENANCE" },
    { ...available, status: "OFFLINE", availableAt: eta },
    { ...printing, currentJob: "" },
    { ...printing, availableAt: null },
    { ...printing, availableAt: "2026-02-31T12:00:00.000Z" },
    { ...printing, availableAt: "2026-12-14T17:30:00+05:30" },
  ]) assert.throws(() => parsePrinterInput(input));
  for (const version of [undefined, null, "1", 0, 1.2, 2_147_483_647]) assert.throws(() => parsePrinterVersion(version));
});

test("printer endpoints reject missing sessions, billing/support roles, technician writes and cross-origin changes", async () => {
  const lead = await harness("WORKSHOP_LEAD");
  assert.equal((await listAdminPrinters(request(), lead.deps)).status, 401);
  assert.equal((await saveAdminPrinter(request("POST", undefined, available), undefined, lead.deps)).status, 401);
  assert.equal((await saveAdminPrinter(request("POST", lead.token, available, "https://other.example.test"), undefined, lead.deps)).status, 403);
  assert.equal(lead.getAccessCount(), 0);
  for (const role of ["BILLING", "SUPPORT", "SLICING_TECH"] as const) {
    const { token, deps, getAccessCount } = await harness(role);
    assert.equal((await listAdminPrinters(request("GET", token), deps)).status, role === "SLICING_TECH" ? 200 : 403);
    assert.equal((await saveAdminPrinter(request("POST", token, available), undefined, deps)).status, 403);
    assert.equal((await saveAdminPrinter(request("PATCH", token, { ...printing, version: 1 }), "fixture1", deps)).status, 403);
    assert.equal(getAccessCount(), role === "SLICING_TECH" ? 1 : 0);
  }
});

test("workshop lead can add, edit, read job details, and return a printer to available", async () => {
  const { token, deps } = await harness("WORKSHOP_LEAD");
  const created = await saveAdminPrinter(request("POST", token, available), undefined, deps);
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const { printer } = await created.json() as { printer: WorkshopPrinter };
  const update = (body: unknown, id = printer.id) => saveAdminPrinter(request("PATCH", token, body), id, deps);
  assert.equal((await saveAdminPrinter(request("POST", token, available), undefined, deps)).status, 409);
  assert.equal((await update({ ...printing })).status, 400);
  assert.equal((await update({ ...printing, version: 1 }, "unknown")).status, 404);
  assert.equal((await update({ ...printing, version: 1 })).status, 200);
  assert.equal((await update({ ...available, version: 1 })).status, 409);
  const response = await listAdminPrinters(request("GET", token), deps);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { printers } = await response.json() as { printers: WorkshopPrinter[] };
  assert.equal(printers[0].status, "PRINTING");
  assert.equal(printers[0].currentJob, "Fixture bracket");
  assert.equal(printers[0].availableAt, eta);

  const maintained = await update({ ...available, status: "MAINTENANCE", notes: "Inspect the fan", version: 2 });
  assert.equal(maintained.status, 200);
  assert.equal((await maintained.json()).printer.currentJob, null);
  const done = await update({ ...available, version: 3 });
  assert.equal(done.status, 200);
  assert.deepEqual((await done.json()).printer, { ...printer, version: 4 });
});

test("API surfaces a storage outage without treating it as an empty fleet", async () => {
  const { token, deps } = await harness("SUPER_ADMIN");
  deps.printers.list = async () => { throw new RepositoryError("Printer storage is unavailable.", "DATABASE_UNAVAILABLE"); };
  const result = await listAdminPrinters(request("GET", token), deps);
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "Printer storage is unavailable." });
});

test("printer writes bound actual body bytes before parsing or accessing the repository", async () => {
  const lead = await harness("WORKSHOP_LEAD");
  const encoder = new TextEncoder();
  const boundary = 16 * 1024;
  const payload = JSON.stringify(available);
  const maximum = encoder.encode(payload.padEnd(boundary, " "));
  const streamRequest = (method: string, chunks: Uint8Array[], contentLength?: string) => {
    const headers = new Headers({
      origin,
      "content-type": "application/json",
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=${lead.token}`,
    });
    if (contentLength !== undefined) headers.set("content-length", contentLength);
    return new NextRequest(`${origin}/api/admin/printers`, {
      method,
      headers,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    });
  };

  for (const req of [
    streamRequest("POST", [maximum], String(boundary + 1)),
    streamRequest("POST", [maximum.subarray(0, 8192), maximum.subarray(8192), encoder.encode(" ")]),
    streamRequest("PATCH", [maximum, encoder.encode(" ")], "20"),
  ]) {
    const response = await saveAdminPrinter(req, req.method === "PATCH" ? "fixture1" : undefined, lead.deps);
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(lead.getAccessCount(), 0);

  const malformed = await saveAdminPrinter(streamRequest("POST", [encoder.encode("{")]), undefined, lead.deps);
  assert.equal(malformed.status, 400);
  assert.equal(lead.getAccessCount(), 0);

  const accepted = await saveAdminPrinter(streamRequest("POST", [maximum]), undefined, lead.deps);
  assert.equal(accepted.status, 201);
  assert.equal(lead.getAccessCount(), 1);
});
