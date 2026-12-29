import test from "node:test";
import assert from "node:assert/strict";
import { answerQuestion, searchKnowledge } from "../js/chatbot.js";

test("matches the customer service discovery and visit-request workflows", () => {
  const search = answerQuestion("How do I find a plumber?", { role: "customer" });
  const visit = answerQuestion("How do I request a service visit?", { role: "customer" });

  assert.equal(search.intentId, "find-provider");
  assert.match(search.text, /customer\/explore\.html/);
  assert.equal(visit.intentId, "request-visit");
  assert.match(visit.text, /customer\/bookings\.html/);
});

test("matches provider gallery phrasing and common spelling mistakes", () => {
  const gallery = answerQuestion("How can I add my completed plumbing work?", { role: "provider" });
  const registration = answerQuestion("How do I regster?", { role: "guest" });

  assert.equal(gallery.intentId, "provider-gallery");
  assert.match(gallery.text, /My Project Gallery/);
  assert.equal(registration.intentId, "register");
});

test("answers quotation, payment, transaction and refund questions", () => {
  const cases = [
    ["What is a quotation?", "quotation-customer"],
    ["How can I pay online?", "payment-customer"],
    ["How can I view my transactions?", "transactions-customer"],
    ["How do I request a refund?", "refund-customer"]
  ];

  for (const [question, expectedIntent] of cases) {
    assert.equal(answerQuestion(question).intentId, expectedIntent, question);
  }
});

test("recognizes Tamil and Tanglish questions", () => {
  const tamil = answerQuestion("புகார் அளிக்க எங்கே செல்ல வேண்டும்?", { role: "customer" });
  const tanglish = answerQuestion("booking request epdi panrathu?", { role: "customer" });

  assert.equal(tamil.intentId, "complaints-customer");
  assert.equal(tamil.language, "tamil");
  assert.match(tamil.text, /customer\/complaints\.html/);
  assert.equal(tanglish.intentId, "request-visit");
  assert.equal(tanglish.language, "tamil");
});

test("uses prior topic for short follow-up questions", () => {
  const followup = answerQuestion("Where do I find it?", {
    role: "customer",
    previousIntent: "request-visit"
  });

  assert.equal(followup.intentId, "request-visit");
  assert.match(followup.text, /For Request a service visit/);
});

test("keeps administrator instructions out of the public browser knowledge", () => {
  const customer = answerQuestion("How do I approve a provider?", { role: "customer" });
  const admin = answerQuestion("How do I approve a provider?", { role: "admin" });

  assert.doesNotMatch(customer.text, /admin\/verification\.html/);
  assert.doesNotMatch(admin.text, /admin\/verification\.html/);
});

test("provides an explicit limitation for unknown topics", () => {
  const result = answerQuestion("Can I connect my smart fridge with a robot?", { role: "customer" });

  assert.equal(result.matched, false);
  assert.match(result.text, /don't have confirmed instructions/);
  assert.equal(searchKnowledge(""), null);
});
