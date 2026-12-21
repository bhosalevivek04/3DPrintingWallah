import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  handlePublicCustomPrintTracking,
  handlePublicOrderTracking,
} from "./public-tracking-handlers";
import {
  generatePublicTrackingReference,
  resetPublicTrackingRateLimitForTests,
} from "./public-tracking";

const order = {
  orderId: "NWL-ORD-" + "A1".repeat(24),
  customerEmail: "registered@example.test",
  status: "Processing / In Production",
  createdAt: 1000,
  updatedAt: 2000,
  estimatedReviewHours: 24,
  tracking: {
    courierName: "Delhivery",
    trackingNumber: "TRACK-123",
    dispatchDate: null,
    estimatedDeliveryDate: null,
  },
};

function request(body: unknown, ip = "192.0.2.90") {
  return new NextRequest("http://localhost/api/order-requests/track", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
}

async function handler(body: unknown, findOrder: (reference: string) => Promise<typeof order | null>, ip?: string) {
  return handlePublicOrderTracking(request(body, ip), { findOrder });
}

async function run() {
  const generatedReferences = new Set(Array.from({ length: 100 }, () => generatePublicTrackingReference("NWL-ORD")));
  assert.equal(generatedReferences.size, 100);
  assert.ok([...generatedReferences].every((reference) => /^NWL-ORD-[0-9A-F]{48}$/.test(reference)));

  resetPublicTrackingRateLimitForTests();
  let lookupCount = 0;
  const valid = await handler(
    { reference: order.orderId, email: "REGISTERED@example.test" },
    async (reference) => {
      lookupCount += 1;
      return reference === order.orderId ? order : null;
    }
  );
  assert.equal(valid.status, 200);
  assert.match(valid.headers.get("cache-control") ?? "", /no-store/);
  const payload = await valid.json();
  assert.deepEqual(Object.keys(payload.order).sort(), [
    "createdAt", "estimatedReviewHours", "reference", "shipment", "status", "updatedAt",
  ]);
  assert.equal(payload.order.shipment.trackingNumber, "TRACK-123");
  assert.equal(JSON.stringify(payload).includes("registered@example.test"), false);
  assert.equal(JSON.stringify(payload).includes("customerEmail"), false);
  assert.equal(JSON.stringify(payload).includes("payment"), false);
  assert.equal(JSON.stringify(payload).includes("internalNotes"), false);

  resetPublicTrackingRateLimitForTests();
  const incorrectEmail = await handler(
    { reference: order.orderId, email: "wrong@example.test" },
    async () => order,
    "192.0.2.91"
  );
  const unknownReference = await handler(
    { reference: "NWL-ORD-" + "0".repeat(48), email: "registered@example.test" },
    async () => null,
    "192.0.2.92"
  );
  assert.equal(incorrectEmail.status, 404);
  assert.equal(unknownReference.status, 404);
  assert.deepEqual(await incorrectEmail.json(), await unknownReference.json());

  resetPublicTrackingRateLimitForTests();
  let calls = 0;
  for (let i = 0; i < 10; i += 1) {
    const response = await handler(
      { reference: `NWL-ORD-guess-${i}`, email: "guesser@example.test" },
      async () => {
        calls += 1;
        return null;
      },
      "192.0.2.93"
    );
    assert.equal(response.status, 404);
  }
  const throttled = await handler(
    { reference: "NWL-ORD-guess-next", email: "guesser@example.test" },
    async () => {
      calls += 1;
      return null;
    },
    "192.0.2.93"
  );
  assert.equal(throttled.status, 429);
  assert.equal(calls, 10);
  assert.ok(Number(throttled.headers.get("retry-after")) > 0);

  resetPublicTrackingRateLimitForTests();
  const malformed = await handler({ reference: "bad", email: "not-an-email" }, async () => null);
  assert.equal(malformed.status, 400);
  assert.equal(lookupCount, 1);

  resetPublicTrackingRateLimitForTests();
  const custom = await handlePublicCustomPrintTracking(
    request({ reference: "NWL-REQ-" + "b2".repeat(24), email: "registered@example.test" }, "192.0.2.94"),
    {
      async findRequest(reference) {
        return {
          referenceId: reference,
          customerEmail: "registered@example.test",
          status: "under_review",
          createdAt: 1000,
          updatedAt: 2000,
          estimatedQuotationHours: 24,
        };
      },
    }
  );
  assert.equal(custom.status, 200);
  const customPayload = await custom.json();
  assert.equal("customerEmail" in customPayload.request, false);
  assert.equal("modelFile" in customPayload.request, false);
  assert.equal("requirements" in customPayload.request, false);
  console.log("[PASS] Public tracking security tests (verification, generic failures, throttling, PII projection).");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
