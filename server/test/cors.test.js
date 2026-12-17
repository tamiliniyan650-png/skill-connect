import assert from "node:assert/strict";
import { test } from "node:test";

process.env.FRONTEND_ORIGINS = "https://skillconnect.example";
const { serverApp } = await import("../index.js");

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

  for (const origin of ["http://localhost:5500", "https://skillconnect.example"]) {
    const response = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
  }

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

  const rejected = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "https://unapproved.example" }
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get("access-control-allow-origin"), null);
});
