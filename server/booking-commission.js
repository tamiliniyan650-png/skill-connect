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
  createdAt
}) {
  const rate = Number(category?.commission);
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
    commissionStatus: "PENDING",
    commissionRate: rate,
    amount: commissionAmount,
    providerAmount: providerEarnings,
    status: "PENDING",
    createdAt,
    updatedAt: createdAt
  };
}
