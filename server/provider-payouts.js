import { createHash } from "node:crypto";
import { isCommissionPayable, payableProviderEarnings } from "./booking-commission.js";

export const MIN_PROVIDER_PAYOUT_AMOUNT = 500;
const ACTIVE_PAYOUT_STATUSES = new Set(["REQUESTED", "APPROVED", "PROCESSING"]);
const PAYOUT_ACTIONS = new Set(["APPROVED", "REJECTED", "PROCESSING", "PAID"]);

function fail(ApiError, code, message) {
  throw new ApiError(code, message);
}

export function normalizePayoutSettings(settings, ApiError) {
  const paymentMethod = String(settings?.paymentMethod || "");
  if (paymentMethod === "UPI") {
    const upiId = String(settings.upiId || "").trim();
    if (!/^[\w.-]{2,100}@[A-Za-z0-9.-]{2,50}$/.test(upiId)) {
      fail(ApiError, "failed-precondition", "Save valid UPI payout details before requesting a withdrawal.");
    }
    return { paymentMethod, paymentDetails: { upiId } };
  }
  if (paymentMethod === "BANK") {
    const accountName = String(settings.accountName || "").trim();
    const accountNumber = String(settings.accountNumber || "").replace(/\s/g, "");
    const ifsc = String(settings.ifsc || "").trim().toUpperCase();
    if (accountName.length < 2 || accountName.length > 100
      || !/^\d{6,34}$/.test(accountNumber)
      || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
      fail(ApiError, "failed-precondition", "Save valid bank payout details before requesting a withdrawal.");
    }
    return { paymentMethod, paymentDetails: { accountName, accountNumber, ifsc } };
  }
  fail(ApiError, "failed-precondition", "Save UPI or bank payout details before requesting a withdrawal.");
}

function amountPaise(value, ApiError, message) {
  const amount = Number(value);
  const paise = Math.round(amount * 100);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(paise) || paise <= 0
    || Math.abs(amount - paise / 100) > 0.000001) {
    fail(ApiError, "invalid-argument", message);
  }
  return paise;
}

function validPayoutDate(value, ApiError) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail(ApiError, "invalid-argument", "Enter a valid payout date.");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    fail(ApiError, "invalid-argument", "Enter a valid payout date.");
  }
  return value;
}

function payoutTransactionReferenceId(reference) {
  const normalized = reference.trim().replace(/\s+/g, " ").toUpperCase();
  return createHash("sha256").update(normalized).digest("hex");
}

export async function requestProviderPayout({
  db,
  FieldValue,
  ApiError,
  userId,
  provider,
  requestId
}) {
  const payoutRef = db.doc(`payouts/${requestId}`);
  const lockRef = db.doc(`providerPayoutLocks/${userId}`);
  const settingsRef = db.doc(`providerPayoutSettings/${userId}`);
  const commissionQuery = db.collection("commissions").where("providerId", "==", userId).limit(400);
  const payoutQuery = db.collection("payouts").where("providerId", "==", userId).limit(400);
  return db.runTransaction(async transaction => {
    const [existingSnapshot, lockSnapshot, settingsSnapshot, commissionSnapshot, payoutSnapshot] =
      await Promise.all([
        transaction.get(payoutRef),
        transaction.get(lockRef),
        transaction.get(settingsRef),
        transaction.get(commissionQuery),
        transaction.get(payoutQuery)
      ]);
    if (existingSnapshot.exists) {
      const existing = existingSnapshot.data();
      if (existing.providerId === userId) {
        return {
          id: requestId,
          amount: Number(existing.amount ?? existing.totalAmount),
          status: existing.status,
          minimumAmount: MIN_PROVIDER_PAYOUT_AMOUNT,
          reused: true
        };
      }
      fail(ApiError, "already-exists", "This payout request ID has already been used.");
    }
    if (commissionSnapshot.size === 400 || payoutSnapshot.size === 400) {
      fail(ApiError, "failed-precondition", "This account has too many payout records for a single request. Contact support.");
    }
    if (!settingsSnapshot.exists || settingsSnapshot.data().providerId !== userId) {
      fail(ApiError, "failed-precondition", "Save UPI or bank payout details before requesting a withdrawal.");
    }
    const { paymentMethod, paymentDetails } = normalizePayoutSettings(settingsSnapshot.data(), ApiError);
    const reservedIds = new Set(payoutSnapshot.docs
      .filter(item => ACTIVE_PAYOUT_STATUSES.has(item.data().status))
      .flatMap(item => Array.isArray(item.data().commissionIds) ? item.data().commissionIds : []));
    const commissions = commissionSnapshot.docs
      .filter(item => isCommissionPayable(item.data()) && !reservedIds.has(item.id));
    const commissionIds = commissions.map(item => item.id);
    const totalAmountPaise = commissions.reduce((total, item) =>
      total + Math.round(payableProviderEarnings(item.data()) * 100), 0);
    if (!commissionIds.length || !Number.isSafeInteger(totalAmountPaise) || totalAmountPaise <= 0) {
      fail(ApiError, "failed-precondition", "There is no available completed-booking balance to request.");
    }
    if (totalAmountPaise < MIN_PROVIDER_PAYOUT_AMOUNT * 100) {
      fail(ApiError, "failed-precondition",
        `The minimum withdrawal is ₹${MIN_PROVIDER_PAYOUT_AMOUNT}. Your available balance is ₹${(totalAmountPaise / 100).toFixed(2)}.`);
    }

    const totalAmount = totalAmountPaise / 100;
    transaction.set(lockRef, {
      version: Number(lockSnapshot.data()?.version || 0) + 1,
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.create(payoutRef, {
      providerId: userId,
      providerName: String(provider.business || provider.name || ""),
      totalAmount,
      amount: totalAmount,
      commissionIds,
      paymentMethod,
      paymentDetails,
      status: "REQUESTED",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return {
      id: requestId,
      amount: totalAmount,
      status: "REQUESTED",
      minimumAmount: MIN_PROVIDER_PAYOUT_AMOUNT,
      reused: false
    };
  });
}

export async function updateProviderPayout({
  db,
  FieldValue,
  ApiError,
  payoutId,
  adminId,
  auditRef,
  action,
  amount,
  paymentMethod,
  transactionReference,
  payoutDate
}) {
  if (!PAYOUT_ACTIONS.has(action)) {
    fail(ApiError, "invalid-argument", "Choose a valid payout action.");
  }
  const payoutRef = db.doc(`payouts/${payoutId}`);
  if (action !== "PAID") {
    const expectedStatus = action === "APPROVED" || action === "REJECTED"
      ? "REQUESTED" : "APPROVED";
    return db.runTransaction(async transaction => {
      const payoutSnapshot = await transaction.get(payoutRef);
      if (!payoutSnapshot.exists) fail(ApiError, "not-found", "Payout request was not found.");
      const payout = payoutSnapshot.data();
      const validStatus = action === "REJECTED"
        ? ACTIVE_PAYOUT_STATUSES.has(payout.status)
        : payout.status === expectedStatus;
      if (!validStatus) {
        fail(ApiError, "failed-precondition", "This payout request has changed. Refresh and retry.");
      }
      const lockRef = db.doc(`providerPayoutLocks/${payout.providerId}`);
      const lockSnapshot = await transaction.get(lockRef);
      const now = FieldValue.serverTimestamp();
      const patch = {
        status: action,
        adminId,
        updatedAt: now,
        ...(action === "APPROVED" ? { approvedBy: adminId, approvedAt: now } : {}),
        ...(action === "REJECTED" ? { rejectedBy: adminId, rejectedAt: now } : {}),
        ...(action === "PROCESSING" ? { processingBy: adminId, processingAt: now } : {})
      };
      transaction.update(payoutRef, patch);
      transaction.set(lockRef, {
        version: Number(lockSnapshot.data()?.version || 0) + 1,
        updatedAt: now
      });
      if (auditRef) {
        transaction.create(auditRef, {
          adminId,
          action: `provider_payout_${action.toLowerCase()}`,
          recordType: "payouts",
          recordId: payoutId,
          status: "SUCCESS",
          createdAt: now
        });
      }
      return { id: payoutId, status: action };
    });
  }

  const paidAmountPaise = amountPaise(amount, ApiError, "Enter a valid payout amount.");
  if (!["BANK", "UPI"].includes(paymentMethod)) {
    fail(ApiError, "invalid-argument", "Choose BANK or UPI as the payout method.");
  }
  const reference = typeof transactionReference === "string" ? transactionReference.trim() : "";
  if (reference.length < 3 || reference.length > 120) {
    fail(ApiError, "invalid-argument", "Enter a transaction reference between 3 and 120 characters.");
  }
  const paidDate = validPayoutDate(payoutDate, ApiError);
  const referenceRef = db.doc(`payoutTransactionReferences/${payoutTransactionReferenceId(reference)}`);

  return db.runTransaction(async transaction => {
    const [payoutSnapshot, referenceSnapshot] = await Promise.all([
      transaction.get(payoutRef),
      transaction.get(referenceRef)
    ]);
    if (!payoutSnapshot.exists) fail(ApiError, "not-found", "Payout request was not found.");
    const payout = payoutSnapshot.data();
    const sameSettlement = payout.status === "PAID"
      && typeof payout.transactionReference === "string"
      && payout.transactionReference.trim().replace(/\s+/g, " ").toUpperCase()
        === reference.trim().replace(/\s+/g, " ").toUpperCase()
      && Math.round(Number(payout.amount ?? payout.totalAmount) * 100) === paidAmountPaise
      && payout.paymentMethod === paymentMethod
      && payout.payoutDate === paidDate;
    if (sameSettlement && referenceSnapshot.exists
      && referenceSnapshot.data().payoutId === payoutId) {
      return { id: payoutId, status: "PAID", amount: paidAmountPaise / 100, reused: true };
    }
    if (payout.status !== "PROCESSING") {
      fail(ApiError, "failed-precondition", "Move the approved payout to PROCESSING before recording its transfer.");
    }
    if (typeof payout.providerId !== "string" || !payout.providerId) {
      fail(ApiError, "failed-precondition", "This payout request has no provider account.");
    }
    const lockRef = db.doc(`providerPayoutLocks/${payout.providerId}`);
    const lockSnapshot = await transaction.get(lockRef);
    if (referenceSnapshot.exists) {
      fail(ApiError, "already-exists", "This transaction reference has already been used for another payout.");
    }
    const commissionIds = payout.commissionIds;
    if (!Array.isArray(commissionIds) || !commissionIds.length || commissionIds.length > 400
      || new Set(commissionIds).size !== commissionIds.length) {
      fail(ApiError, "failed-precondition", "This payout has no valid commission allocation.");
    }
    const commissionRefs = commissionIds.map(id => db.doc(`commissions/${id}`));
    const commissionSnapshots = await Promise.all(commissionRefs.map(ref => transaction.get(ref)));
    if (commissionSnapshots.some(snapshot => !snapshot.exists
      || !isCommissionPayable(snapshot.data())
      || snapshot.data().providerId !== payout.providerId
      || snapshot.data().payoutId)) {
      fail(ApiError, "failed-precondition", "One or more commission records are no longer available for payout.");
    }
    const payableAmountPaise = commissionSnapshots.reduce((total, snapshot) =>
      total + Math.round(payableProviderEarnings(snapshot.data()) * 100), 0);
    if (!Number.isSafeInteger(payableAmountPaise) || payableAmountPaise <= 0) {
      fail(ApiError, "failed-precondition", "The reserved provider earnings are invalid.");
    }
    const requestedAmountPaise = amountPaise(payout.amount ?? payout.totalAmount, ApiError,
      "The payout request has an invalid amount.");
    if (paidAmountPaise !== requestedAmountPaise || paidAmountPaise !== payableAmountPaise) {
      fail(ApiError, "failed-precondition",
        "The payout amount must exactly match the reserved provider earnings. Refresh the payout request.");
    }

    const now = FieldValue.serverTimestamp();
    const requestedMethod = payout.paymentMethod;
    transaction.create(referenceRef, {
      transactionReference: reference,
      payoutId,
      providerId: payout.providerId,
      adminId,
      amount: paidAmountPaise / 100,
      paymentMethod,
      createdAt: now
    });
    transaction.update(payoutRef, {
      status: "PAID",
      amount: paidAmountPaise / 100,
      totalAmount: paidAmountPaise / 100,
      requestedPaymentMethod: requestedMethod,
      paymentMethod,
      transactionReference: reference,
      payoutDate: paidDate,
      adminId,
      paidBy: adminId,
      paidAt: now,
      updatedAt: now
    });
    transaction.set(lockRef, {
      version: Number(lockSnapshot.data()?.version || 0) + 1,
      updatedAt: now
    });
    commissionRefs.forEach(ref => transaction.update(ref, {
      status: "PAID",
      commissionStatus: "PAID",
      payoutId,
      updatedAt: now
    }));
    if (auditRef) {
      transaction.create(auditRef, {
        adminId,
        action: "provider_payout_paid",
        recordType: "payouts",
        recordId: payoutId,
        status: "SUCCESS",
        createdAt: now
      });
    }
    return { id: payoutId, status: "PAID", amount: paidAmountPaise / 100 };
  });
}
