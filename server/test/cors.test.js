import assert from "node:assert/strict";
import { test } from "node:test";

process.env.FRONTEND_ORIGINS = "https://skillconnect.example";
process.env.NODE_ENV = "test";
process.env.GCLOUD_PROJECT = "demo-skillconnect-server-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= "127.0.0.1:9099";
const { createModulePaymentOrder, serverApp } = await import("../index.js");

test("rejects new featured listing payment orders", async () => {
  await assert.rejects(
    createModulePaymentOrder({ user: { uid: "provider-test" }, body: { type: "FEATURED" } }),
    error => error.code === "invalid-argument"
  );
});

test("keeps local origins allowed alongside configured deployed origins", async t => {
  const server = serverApp.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const origin of [
    "http://localhost:5500",
    "http://localhost:3000",
    "https://skillconnect.example",
    "https://skill-connect-91b26.web.app",
    "https://skill-connect-91b26.firebaseapp.com"
  ]) {
    const response = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
  }

  const preflight = await fetch(`${baseUrl}/api/payments/quotation-orders`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://skill-connect-91b26.web.app",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://skill-connect-91b26.web.app"
  );
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);

  const moduleOrder = await fetch(`${baseUrl}/api/payments/module-orders`, {
    method: "POST",
    headers: {
      Origin: "https://skillconnect.example",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ type: "FEATURED" })
  });
  assert.equal(moduleOrder.status, 401);
  assert.equal(
    moduleOrder.headers.get("access-control-allow-origin"),
    "https://skillconnect.example"
  );

  const quotationOrder = await fetch(`${baseUrl}/api/payments/quotation-orders`, {
    method: "POST",
    headers: {
      Origin: "https://skill-connect-91b26.web.app",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ quotationId: "test-quotation" })
  });
  assert.equal(quotationOrder.status, 401);
  assert.equal(
    quotationOrder.headers.get("access-control-allow-origin"),
    "https://skill-connect-91b26.web.app"
  );

  const featuredRequest = await fetch(`${baseUrl}/api/featured-requests`, {
    method: "POST",
    headers: {
      Origin: "https://skillconnect.example",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ packageId: "FEATURED-30" })
  });
  assert.equal(featuredRequest.status, 404);

  const rejected = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "https://unapproved.example" }
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get("access-control-allow-origin"), null);
});
