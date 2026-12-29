function invalidArgument(ApiError, message) {
  throw new ApiError("invalid-argument", message);
}

export function notificationPreferenceField(role, type) {
  if (role === "Customer") {
    if (type === "BOOKING_CONFIRMED") return "bookingConfirmations";
    if (type.startsWith("BOOKING_")) return "bookingStatusUpdates";
    if (type.startsWith("QUOTATION_")) return "quotationNotifications";
    if (["PAYMENT_COMPLETED", "PAYMENT_FAILED"].includes(type)) return "paymentNotifications";
    if (type === "REVIEW_REMINDER") return "reviewReminders";
    if (type === "PLATFORM_ANNOUNCEMENT") return "generalAnnouncements";
    return "";
  }
  if (role === "Service Provider") {
    if (type === "BOOKING_CREATED") return "newBookingRequests";
    if (["BOOKING_ACCEPTED", "BOOKING_CONFIRMED"].includes(type)) return "bookingConfirmations";
    if (["BOOKING_CANCELLED", "BOOKING_REJECTED"].includes(type)) return "bookingCancellations";
    if (type.startsWith("QUOTATION_")) return "newQuotations";
    if (type === "CHAT_MESSAGE") return "customerMessages";
    if (type === "CUSTOMER_REVIEW") return "customerReviews";
    if (["PAYMENT_RECEIVED", "PAYOUT_APPROVED", "PAYOUT_REJECTED", "PAYOUT_PROCESSING", "PAYOUT_PAID"].includes(type)) {
      return "paymentUpdates";
    }
    if (type === "PLATFORM_ANNOUNCEMENT") return "generalAnnouncements";
  }
  return "";
}

export function notificationPreferenceEnabled(settings, role, type) {
  const key = notificationPreferenceField(role, type);
  return !key || settings?.notificationPreferences?.[key] !== false;
}

function policyTime(policy) {
  const timestamp = Date.parse(policy?.effectiveAt || "");
  return Number.isFinite(timestamp) ? timestamp : Number.POSITIVE_INFINITY;
}

export function resolveEffectiveCommissionPolicy(configuration, now = Date.now()) {
  if (!configuration) return null;
  const scheduled = configuration.scheduled;
  if (scheduled && policyTime(scheduled) <= now) return scheduled;
  return configuration.current || null;
}

export function stageCommissionPolicy(configuration, nextPolicy, now = Date.now()) {
  const activePolicy = resolveEffectiveCommissionPolicy(configuration, now);
  if (policyTime(nextPolicy) > now) {
    return { current: activePolicy, scheduled: nextPolicy };
  }
  return { current: nextPolicy, scheduled: null };
}

export function validateCommissionPolicy(input, ApiError, now = Date.now()) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["defaultPercentage", "active", "effectiveAt"].includes(key))) {
    return invalidArgument(ApiError, "Commission settings contain unsupported fields.");
  }
  const defaultPercentage = Number(input.defaultPercentage);
  const effectiveDate = new Date(input.effectiveAt);
  if (typeof input.defaultPercentage === "boolean"
    || !Number.isFinite(defaultPercentage)
    || defaultPercentage < 0
    || defaultPercentage > 100
    || Math.round(defaultPercentage * 100) !== defaultPercentage * 100
    || typeof input.active !== "boolean"
    || typeof input.effectiveAt !== "string"
    || Number.isNaN(effectiveDate.getTime())
    || effectiveDate.toISOString() !== input.effectiveAt) {
    return invalidArgument(ApiError,
      "Enter a commission from 0 to 100 with at most two decimal places, a boolean activation state, and a valid ISO effective date.");
  }
  if (effectiveDate.getTime() > now + 5 * 365 * 24 * 60 * 60 * 1000) {
    return invalidArgument(ApiError, "The commission effective date cannot be more than five years in the future.");
  }
  return {
    defaultPercentage,
    active: input.active,
    effectiveAt: effectiveDate.toISOString()
  };
}

export function validateGeneralSettings(input, ApiError) {
  const allowed = ["websiteName", "websiteDescription", "supportEmail", "supportPhone"];
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !allowed.includes(key))) {
    return invalidArgument(ApiError, "Platform settings contain unsupported fields.");
  }
  const websiteName = typeof input.websiteName === "string" ? input.websiteName.trim() : "";
  const websiteDescription = typeof input.websiteDescription === "string" ? input.websiteDescription.trim() : "";
  const supportEmail = typeof input.supportEmail === "string" ? input.supportEmail.trim() : "";
  const supportPhone = typeof input.supportPhone === "string" ? input.supportPhone.trim() : "";
  if (!websiteName || websiteName.length > 120 || websiteDescription.length > 1000
    || supportEmail.length > 254 || supportPhone.length > 30
    || (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail))) {
    return invalidArgument(ApiError, "Enter valid website and support contact details within the documented length limits.");
  }
  return { websiteName, websiteDescription, supportEmail, supportPhone };
}
