import assert from "node:assert/strict";
import { test } from "node:test";
import { errorText, razorpayOrderFailure } from "../payment-errors.js";

test("formats Razorpay SDK response errors without exposing unrelated fields", () => {
  const secret = "must-not-be-logged";
  const message = errorText({
    statusCode: 401,
    error: {
      code: "BAD_REQUEST_ERROR",
      description: "Authentication failed.",
      reason: "invalid_credentials",
      key_secret: secret
    },
    key_secret: secret
  });

  assert.equal(message, "HTTP 401: BAD_REQUEST_ERROR: Authentication failed.: invalid_credentials");
  assert.equal(message.includes(secret), false);
});

test("formats network errors and bounds multiline descriptions", () => {
  assert.equal(errorText(new Error("connect ECONNREFUSED")), "connect ECONNREFUSED");
  assert.equal(
    errorText({ statusCode: 502, error: { description: `upstream unavailable\n${"x".repeat(400)}` } }).length,
    310
  );
});

test("reports Razorpay authentication failures as configuration errors", () => {
  const error = razorpayOrderFailure({ statusCode: 401 });
  assert.equal(error.code, "failed-precondition");
  assert.match(error.message, /matching active test-mode Key ID and Key Secret/);
});

test("keeps other Razorpay order failures retryable", () => {
  const error = razorpayOrderFailure({ statusCode: 503 });
  assert.equal(error.code, "unavailable");
});
