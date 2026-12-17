import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { signatureMatches } from "../payment-crypto.js";

test("valid Razorpay Checkout signatures are accepted", () => {
  const secret = "test-key-secret";
  const message = "order_test_123|pay_test_456";
  const signature = createHmac("sha256", secret).update(message).digest("hex");
  assert.equal(signatureMatches(secret, message, signature), true);
});

test("invalid, malformed, and wrong-secret signatures are rejected", () => {
  const message = "order_test_123|pay_test_456";
  const signature = createHmac("sha256", "test-key-secret").update(message).digest("hex");
  assert.equal(signatureMatches("wrong-secret", message, signature), false);
  assert.equal(signatureMatches("test-key-secret", `${message}-changed`, signature), false);
  assert.equal(signatureMatches("test-key-secret", message, "not-a-signature"), false);
});

test("webhook signatures are verified against the exact raw body bytes", () => {
  const secret = "webhook-secret";
  const rawBody = Buffer.from('{"event":"refund.processed","payload":{}}');
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  assert.equal(signatureMatches(secret, rawBody, signature), true);
  assert.equal(signatureMatches(secret, Buffer.from(rawBody.toString() + " "), signature), false);
});
