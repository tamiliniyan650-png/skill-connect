import assert from "node:assert/strict";
import { test } from "node:test";
import { answerAdminQuestion } from "../chatbot.js";

class TestApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fakeDb(role) {
  return {
    doc(path) {
      assert.match(path, /^users\/[^/]+$/);
      return {
        async get() {
          return {
            exists: role !== null,
            data: () => role === null ? undefined : { role }
          };
        }
      };
    }
  };
}

test("does not return admin instructions to customer profiles", async () => {
  await assert.rejects(
    answerAdminQuestion({
      db: fakeDb("Customer"),
      userId: "customer-1",
      question: "How do I approve a provider?",
      ApiError: TestApiError
    }),
    error => error.code === "permission-denied"
  );
});

test("returns admin verification instructions only for an admin profile", async () => {
  const result = await answerAdminQuestion({
    db: fakeDb("Administrator"),
    userId: "admin-1",
    question: "How do I approve a provider?",
    ApiError: TestApiError
  });

  assert.equal(result.intentId, "admin-verification");
  assert.match(result.text, /admin\/verification\.html/);
});

test("covers all administrator portal workflow areas", async () => {
  const cases = [
    ["How do I manage categories?", "admin-categories"],
    ["How do I manage bookings?", "admin-bookings"],
    ["How do I view transactions?", "admin-transactions"],
    ["How do I manage users?", "admin-users"],
    ["How do I monitor provider verification?", "admin-verification"],
    ["How do I manage payouts?", "admin-payouts"],
    ["How do I manage complaints?", "admin-complaints"],
    ["How do I manage subscriptions?", "admin-modules"]
  ];

  for (const [question, expectedIntent] of cases) {
    const result = await answerAdminQuestion({
      db: fakeDb("admin"),
      userId: "admin-1",
      question,
      ApiError: TestApiError
    });
    assert.equal(result.intentId, expectedIntent, question);
  }
});

test("supports Tamil and contextual admin follow-ups after role verification", async () => {
  const first = await answerAdminQuestion({
    db: fakeDb("admin"),
    userId: "admin-1",
    question: "நிர்வாகி booking",
    ApiError: TestApiError
  });
  const followup = await answerAdminQuestion({
    db: fakeDb("admin"),
    userId: "admin-1",
    question: "அடுத்து எங்கே?",
    previousIntent: first.intentId,
    ApiError: TestApiError
  });

  assert.equal(first.intentId, "admin-bookings");
  assert.equal(followup.intentId, "admin-bookings");
  assert.match(followup.text, /admin\/bookings\.html/);
});

test("requires a user profile and bounds the submitted question", async () => {
  await assert.rejects(
    answerAdminQuestion({
      db: fakeDb("admin"),
      userId: "",
      question: "Manage categories",
      ApiError: TestApiError
    }),
    error => error.code === "unauthenticated"
  );
  await assert.rejects(
    answerAdminQuestion({
      db: fakeDb("admin"),
      userId: "admin-1",
      question: "x".repeat(501),
      ApiError: TestApiError
    }),
    error => error.code === "invalid-argument"
  );
});
