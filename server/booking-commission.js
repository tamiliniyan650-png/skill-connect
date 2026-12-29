function invalidCommissionConfiguration(message) {
  const error = new Error(message);
  error.code = "failed-precondition";
  return error;
}

export async function resolveBookingCategoryRef(db, booking) {
  if (typeof booking.categoryId === "string" && booking.categoryId) {
    return db.doc(`categories/${booking.categoryId}`);
  }

  const providerSnapshot = await db.doc(`providers/${booking.providerId}`).get();
  const provider = providerSnapshot.data();
  const categoryName = String(provider?.category || provider?.service || "").trim();
  if (!categoryName) {
    throw invalidCommissionConfiguration("The booking has no service category for commission calculation.");
  }

  const categoryQuery = await db.collection("categories")
    .where("name", "==", categoryName)
    .limit(2)
    .get();
  if (categoryQuery.size !== 1) {
    throw invalidCommissionConfiguration("The provider service category is missing or ambiguous.");
  }
  return categoryQuery.docs[0].ref;
}

export function buildBookingCommission({
  booking,
  category,
  bookingId,
  paymentId,
  amountPaise,
  createdAt,
  commissionPolicy = null
}) {
  const rate = commissionPolicy
    ? commissionPolicy.active === true ? Number(commissionPolicy.defaultPercentage) : 0
    : Number(category?.commission);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw invalidCommissionConfiguration("The service category has an invalid commission percentage.");
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1) {
    throw invalidCommissionConfiguration("The verified service amount is invalid.");
  }

  const commissionPaise = Math.round(amountPaise * rate / 100);
  const providerEarningsPaise = amountPaise - commissionPaise;
  const commissionAmount = commissionPaise / 100;
  const providerEarnings = providerEarningsPaise / 100;
  return {
    bookingId,
    paymentId,
    customerId: booking.customerId,
    customerName: booking.customerName || "",
    providerId: booking.providerId,
    providerName: booking.providerName || "",
    categoryId: category.id,
    serviceCategory: category.name,
    serviceAmount: amountPaise / 100,
    commissionPercentage: rate,
    commissionAmount,
    providerEarnings,
    paymentStatus: "PAID",
    commissionStatus: "EARNED",
    commissionRate: rate,
    amount: commissionAmount,
    providerAmount: providerEarnings,
    status: "EARNED",
    createdAt,
    updatedAt: createdAt,
    ...(commissionPolicy ? {
      commissionPolicyEffectiveAt: commissionPolicy.effectiveAt,
      commissionPolicyActive: commissionPolicy.active === true
    } : {})
  };
}

export function isCommissionPayable(commission) {
  if (["REFUND_PENDING", "REFUNDED"].includes(commission.paymentStatus)
    || commission.commissionStatus === "REFUNDED"
    || commission.status === "REFUNDED") {
    return false;
  }
  if (commission.commissionStatus === "EARNED") {
    return ["PAID", "PARTIALLY_REFUNDED"].includes(commission.paymentStatus);
  }
  if (commission.commissionStatus === "PENDING" && commission.paymentStatus === "PAID") return true;
  return !commission.commissionStatus && commission.status === "PENDING"
    && commission.paymentStatus === "PAID";
}

export function payableProviderEarnings(commission) {
  const earnings = Number(commission.providerEarnings ?? commission.providerAmount ?? 0);
  const reversal = Number(commission.providerEarningsReversal || 0);
  return Math.max(0, Math.round((earnings - reversal) * 100) / 100);
}

export function buildCommissionRefundUpdate(commission, {
  paymentStatus,
  refundAmountPaise,
  serviceAmountPaise,
  refundId,
  updatedAt
}) {
  const update = { paymentStatus, updatedAt };
  if (paymentStatus === "REFUND_PENDING") return update;

  const refundFraction = Math.min(1, refundAmountPaise / serviceAmountPaise);
  const commissionAmount = Number(commission.commissionAmount ?? commission.amount ?? 0);
  const providerEarnings = Number(commission.providerEarnings ?? commission.providerAmount ?? 0);
  const commissionReversalAmount = Math.round(commissionAmount * 100 * refundFraction) / 100;
  const providerEarningsReversal = Math.round(providerEarnings * 100 * refundFraction) / 100;
  const providerWasPaid = commission.commissionStatus === "PAID" || commission.status === "PAID";
  Object.assign(update, {
    refundId,
    refundAmount: refundAmountPaise / 100,
    commissionReversalAmount,
    providerEarningsReversal
  });
  if (refundAmountPaise >= serviceAmountPaise) {
    Object.assign(update, {
      status: "REFUNDED",
      commissionStatus: "REFUNDED",
      refundedAt: updatedAt
    });
  }
  if (providerWasPaid && providerEarningsReversal > 0) {
    Object.assign(update, {
      providerRecoveryRequired: true,
      providerRecoveryAmount: providerEarningsReversal
    });
  }
  return update;
}
