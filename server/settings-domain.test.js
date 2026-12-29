import assert from "node:assert/strict";
import { test } from "node:test";
import {
  notificationPreferenceEnabled,
  notificationPreferenceField,
  resolveEffectiveCommissionPolicy,
  stageCommissionPolicy,
  validateCommissionPolicy,
  validateGeneralSettings
} from "./settings-domain.js";

class TestApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

test("notification preferences map each portal event and default to enabled", () => {
  assert.equal(notificationPreferenceField("Customer", "REVIEW_REMINDER"), "reviewReminders");
  assert.equal(notificationPreferenceField("Customer", "PAYMENT_FAILED"), "paymentNotifications");
  assert.equal(notificationPreferenceField("Service Provider", "PAYOUT_PAID"), "paymentUpdates");
  assert.equal(notificationPreferenceEnabled({}, "Customer", "REVIEW_REMINDER"), true);
  assert.equal(notificationPreferenceEnabled({
    notificationPreferences: { reviewReminders: false }
  }, "Customer", "REVIEW_REMINDER"), false);
  assert.equal(notificationPreferenceEnabled({
    notificationPreferences: { unrelated: false }
  }, "Customer", "REVIEW_REMINDER"), true);
});

test("commission policies stage future changes and resolve the effective policy", () => {
  const current = {
    defaultPercentage: 10,
    active: true,
    effectiveAt: "2026-01-01T00:00:00.000Z"
  };
  const scheduled = {
    defaultPercentage: 12.5,
    active: false,
    effectiveAt: "2027-01-01T00:00:00.000Z"
  };
  const configuration = stageCommissionPolicy({ current }, scheduled, Date.parse("2026-06-01T00:00:00.000Z"));
  assert.deepEqual(configuration, { current, scheduled });
  assert.equal(resolveEffectiveCommissionPolicy(configuration, Date.parse("2026-06-01T00:00:00.000Z")), current);
  assert.equal(resolveEffectiveCommissionPolicy(configuration, Date.parse("2027-01-01T00:00:00.000Z")), scheduled);
});

test("admin setting validators reject unsupported or malformed values", () => {
  assert.deepEqual(validateGeneralSettings({
    websiteName: " SkillConnect ",
    websiteDescription: " Help users find trusted services. ",
    supportEmail: "help@example.test",
    supportPhone: "+1 555 0100"
  }, TestApiError), {
    websiteName: "SkillConnect",
    websiteDescription: "Help users find trusted services.",
    supportEmail: "help@example.test",
    supportPhone: "+1 555 0100"
  });
  assert.throws(() => validateGeneralSettings({
    websiteName: "SkillConnect",
    supportEmail: "not-an-email",
    unexpected: true
  }, TestApiError), { code: "invalid-argument" });
  assert.throws(() => validateCommissionPolicy({
    defaultPercentage: 10.001,
    active: true,
    effectiveAt: "2026-06-01T00:00:00.000Z"
  }, TestApiError, Date.parse("2026-01-01T00:00:00.000Z")), { code: "invalid-argument" });
});
