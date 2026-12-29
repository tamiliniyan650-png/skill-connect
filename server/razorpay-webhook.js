import { createHash } from "node:crypto";
import { buildBookingCommission, resolveBookingCategoryRef } from "./booking-commission.js";
import {
  notificationPreferenceEnabled,
  resolveEffectiveCommissionPolicy
} from "./settings-domain.js";

function webhookHistoryEntry(action, paymentId) {
  return {
    action,
    by: "razorpay-webhook",
    at: new Date().toISOString(),
    reference: paymentId
  };
}

export async function processRazorpayBookingWebhook({
  db,
  FieldValue,
  body,
  eventId,
  rawBody
}) {
  const event = body?.event;
  const successfulEvent = ["order.paid", "payment.captured"].includes(event);
  const failedEvent = event === "payment.failed";
  if (!successfulEvent && !failedEvent) return { status: "ignored" };

  const payment = body?.payload?.payment?.entity;
  const order = body?.payload?.order?.entity;
  const paymentId = payment?.id;
  const orderId = payment?.order_id || order?.id;
  const amountPaise = Number(payment?.amount);
  if (typeof paymentId !== "string" || typeof orderId !== "string"
    || !Number.isSafeInteger(amountPaise) || amountPaise < 1
    || payment?.currency !== "INR"
    || (successfulEvent && payment?.status !== "captured")
    || (failedEvent && payment?.status !== "failed")) {
    return { status: "invalid" };
  }

  const paymentOrderQuery = await db.collection("paymentOrders")
    .where("orderId", "==", orderId)
    .limit(1)
    .get();
  if (paymentOrderQuery.empty) {
    const quotationOrderQuery = await db.collection("quotationPaymentOrders")
      .where("orderId", "==", orderId)
      .limit(1)
      .get();
    if (quotationOrderQuery.empty) return { status: "unmatched" };
    if (!successfulEvent) return { status: "ignored" };
    return processRazorpayQuotationWebhook({
      db,
      FieldValue,
      event,
      eventId,
      rawBody,
      paymentId,
      orderId,
      amountPaise,
      orderDocument: quotationOrderQuery.docs[0]
    });
  }

  const orderDocument = paymentOrderQuery.docs[0];
  const paymentOrder = orderDocument.data();
  const bookingId = paymentOrder.bookingId;
  if (typeof bookingId !== "string" || !bookingId) return { status: "unmatched" };

  const eventKey = createHash("sha256")
    .update(typeof eventId === "string" && eventId.trim() ? eventId : rawBody)
    .digest("hex");
  const eventRef = db.doc(`razorpayWebhookEvents/${eventKey}`);
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const transactionRef = db.doc(`transactions/${bookingId}`);
  const commissionRef = db.doc(`commissions/COM${bookingId}`);
  const commissionPolicyRef = db.doc("platformSettings/commission");
  const paymentRef = orderDocument.ref;
  const initialBookingSnapshot = await bookingRef.get();
  if (!initialBookingSnapshot.exists) return { status: "unmatched" };
  const customerSettingsRef = db.doc(`userSettings/${initialBookingSnapshot.data().customerId}`);
  const providerSettingsRef = db.doc(`providerSettings/${initialBookingSnapshot.data().providerId}`);
  const failureNotificationRef = failedEvent
    ? db.doc(`notifications/PAYMENT_UNSUCCESSFUL_${paymentId}_${initialBookingSnapshot.data().customerId}`)
    : null;
  const categoryRef = successfulEvent
    ? await resolveBookingCategoryRef(db, initialBookingSnapshot.data())
    : null;

  return db.runTransaction(async transaction => {
    const [eventSnapshot, orderSnapshot, bookingSnapshot, paymentSnapshot, categorySnapshot, commissionSnapshot, failureNotificationSnapshot, commissionPolicySnapshot, customerSettingsSnapshot, providerSettingsSnapshot] = await Promise.all([
      transaction.get(eventRef),
      transaction.get(paymentRef),
      transaction.get(bookingRef),
      transaction.get(transactionRef),
      categoryRef ? transaction.get(categoryRef) : Promise.resolve(null),
      successfulEvent ? transaction.get(commissionRef) : Promise.resolve(null),
      failureNotificationRef ? transaction.get(failureNotificationRef) : Promise.resolve(null),
      successfulEvent ? transaction.get(commissionPolicyRef) : Promise.resolve(null),
      transaction.get(customerSettingsRef),
      successfulEvent ? transaction.get(providerSettingsRef) : Promise.resolve(null)
    ]);

    if (eventSnapshot.exists) return { status: "duplicate" };

    const currentOrder = orderSnapshot.data();
    const booking = bookingSnapshot.data();
    const existingPayment = paymentSnapshot.data();
    const eventRecord = {
      eventId: eventKey,
      event,
      orderId,
      paymentId,
      status: "IGNORED",
      processedAt: FieldValue.serverTimestamp()
    };

    if (!orderSnapshot.exists || !bookingSnapshot.exists
      || currentOrder.orderId !== orderId
      || currentOrder.bookingId !== bookingId
      || currentOrder.userId !== booking.customerId
      || currentOrder.amountPaise !== amountPaise
      || Math.round(Number(booking.amount) * 100) !== amountPaise
      || currentOrder.currency !== "INR"
      || booking.paymentMethod !== "Online") {
      transaction.create(eventRef, eventRecord);
      return { status: "ignored" };
    }

    if (successfulEvent) {
      if (paymentSnapshot.exists) {
        const alreadyRecorded = existingPayment.gateway === "razorpay"
          && existingPayment.status === "PAID"
          && existingPayment.razorpayPaymentId === paymentId;
        transaction.create(eventRef, { ...eventRecord, status: alreadyRecorded ? "PROCESSED" : "IGNORED" });
        return { status: alreadyRecorded ? "already-paid" : "ignored" };
      }

      const bookingAwaitingPayment = booking.paymentStatus === "PENDING"
        && ["PENDING", "CANCELLED"].includes(booking.status);
      const orderAwaitingPayment = ["CREATED", "VERIFYING"].includes(currentOrder.status)
        && (currentOrder.status !== "VERIFYING" || currentOrder.verificationPaymentId === paymentId);
      if (!bookingAwaitingPayment || !orderAwaitingPayment) {
        transaction.create(eventRef, eventRecord);
        return { status: "ignored" };
      }

      const now = FieldValue.serverTimestamp();
      if (!categorySnapshot?.exists) throw new Error("The service category is unavailable for commission calculation.");
      if (commissionSnapshot?.exists) throw new Error("A commission record already exists without its payment transaction.");
      const commission = buildBookingCommission({
        booking,
        category: { ...categorySnapshot.data(), id: categorySnapshot.id },
        bookingId,
        paymentId,
        amountPaise,
        createdAt: now,
        commissionPolicy: resolveEffectiveCommissionPolicy(commissionPolicySnapshot?.data())
      });
      transaction.update(bookingRef, {
        paymentStatus: "PAID",
        lastPaymentAttemptStatus: FieldValue.delete(),
        lastPaymentAttemptId: FieldValue.delete(),
        lastPaymentAttemptAt: FieldValue.delete(),
        updatedAt: now
      });
      transaction.create(transactionRef, {
        bookingId,
        userId: booking.customerId,
        customerName: booking.customerName,
        providerId: booking.providerId,
        providerName: booking.providerName,
        amount: booking.amount,
        currency: "INR",
        paymentMethod: "Online",
        gateway: "razorpay",
        status: "PAID",
        categoryId: commission.categoryId,
        serviceCategory: commission.serviceCategory,
        serviceAmount: commission.serviceAmount,
        commissionPercentage: commission.commissionPercentage,
        commissionAmount: commission.commissionAmount,
        providerEarnings: commission.providerEarnings,
        commissionStatus: commission.commissionStatus,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        history: [webhookHistoryEntry("PAYMENT_CAPTURED", paymentId)],
        createdAt: now,
        updatedAt: now
      });
      transaction.create(commissionRef, commission);
      transaction.update(paymentRef, {
        status: "VERIFIED",
        paymentStatus: "PAID",
        verificationPaymentId: paymentId,
        verifiedAt: now,
        lastPaymentId: FieldValue.delete(),
        lastPaymentStatus: FieldValue.delete(),
        updatedAt: now
      });
      transaction.create(eventRef, { ...eventRecord, status: "PROCESSED" });
      const customerNotificationRef = db.doc(`notifications/PAYMENT_COMPLETED_${paymentId}_${booking.customerId}`);
      const providerNotificationRef = db.doc(`notifications/PAYMENT_RECEIVED_${paymentId}_${booking.providerId}`);
      if (notificationPreferenceEnabled(customerSettingsSnapshot.data(), "Customer", "PAYMENT_COMPLETED")) {
        transaction.create(customerNotificationRef, {
          userId: booking.customerId,
          title: "Payment completed",
          message: `Payment for booking ${bookingId} was verified successfully.`,
          type: "PAYMENT_COMPLETED",
          read: false,
          createdAt: now,
          updatedAt: now,
          relatedId: paymentId,
          relatedType: "PAYMENT",
          actorId: booking.customerId,
          actionUrl: "/customer/bookings.html"
        });
      }
      if (notificationPreferenceEnabled(providerSettingsSnapshot?.data(), "Service Provider", "PAYMENT_RECEIVED")) {
        transaction.create(providerNotificationRef, {
          userId: booking.providerId,
          title: "Payment received",
          message: `Payment of ₹${Number(booking.amount).toFixed(2)} was received for booking ${bookingId}.`,
          type: "PAYMENT_RECEIVED",
          read: false,
          createdAt: now,
          updatedAt: now,
          relatedId: paymentId,
          relatedType: "PAYMENT",
          actorId: booking.customerId,
          actionUrl: "/provider/earnings.html"
        });
      }
      return { status: "processed" };
    }

    if (existingPayment?.status === "PAID" || currentOrder.status === "VERIFIED"
      || booking.paymentStatus !== "PENDING") {
      transaction.create(eventRef, eventRecord);
      return { status: "ignored" };
    }

    const now = FieldValue.serverTimestamp();
    transaction.update(bookingRef, {
      lastPaymentAttemptStatus: "FAILED",
      lastPaymentAttemptId: paymentId,
      lastPaymentAttemptAt: now,
      updatedAt: now
    });
    transaction.update(paymentRef, {
      paymentStatus: "FAILED",
      lastPaymentId: paymentId,
      lastPaymentStatus: "FAILED",
      updatedAt: now
    });
    if (!failureNotificationSnapshot?.exists
      && notificationPreferenceEnabled(customerSettingsSnapshot.data(), "Customer", "PAYMENT_FAILED")) {
      transaction.create(failureNotificationRef, {
        userId: booking.customerId,
        title: "Payment unsuccessful",
        message: `Payment for booking ${bookingId} failed. Please retry from My Bookings.`,
        type: "PAYMENT_FAILED",
        read: false,
        createdAt: now,
        updatedAt: now,
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: booking.customerId,
        actionUrl: "/customer/bookings.html"
      });
    }
    transaction.create(eventRef, { ...eventRecord, status: "PROCESSED" });
    return { status: "failed" };
  });
}

async function processRazorpayQuotationWebhook({
  db,
  FieldValue,
  event,
  eventId,
  rawBody,
  paymentId,
  orderId,
  amountPaise,
  orderDocument
}) {
  const paymentOrder = orderDocument.data();
  const quotationId = paymentOrder.quotationId || orderDocument.id;
  const bookingId = paymentOrder.bookingId;
  if (typeof quotationId !== "string" || !quotationId
    || typeof bookingId !== "string" || !bookingId) {
    return { status: "unmatched" };
  }

  const eventKey = createHash("sha256")
    .update(typeof eventId === "string" && eventId.trim() ? eventId : rawBody)
    .digest("hex");
  const eventRef = db.doc(`razorpayWebhookEvents/${eventKey}`);
  const orderRef = orderDocument.ref;
  const quotationRef = db.doc(`quotations/${quotationId}`);
  const paymentRef = db.doc(`quotationPayments/${quotationId}`);
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const transactionRef = db.doc(`transactions/${bookingId}`);
  const commissionRef = db.doc(`commissions/COM${bookingId}`);
  const commissionPolicyRef = db.doc("platformSettings/commission");
  const bookingSnapshot = await bookingRef.get();
  if (!bookingSnapshot.exists) return { status: "unmatched" };
  const customerSettingsRef = db.doc(`userSettings/${bookingSnapshot.data().customerId}`);
  const providerSettingsRef = db.doc(`providerSettings/${bookingSnapshot.data().providerId}`);
  const categoryRef = await resolveBookingCategoryRef(db, bookingSnapshot.data());

  return db.runTransaction(async transaction => {
    const [
      eventSnapshot, orderSnapshot, quotationSnapshot, paymentSnapshot,
      currentBookingSnapshot, categorySnapshot, commissionSnapshot, transactionSnapshot,
      commissionPolicySnapshot, customerSettingsSnapshot, providerSettingsSnapshot
    ] = await Promise.all([
      transaction.get(eventRef),
      transaction.get(orderRef),
      transaction.get(quotationRef),
      transaction.get(paymentRef),
      transaction.get(bookingRef),
      transaction.get(categoryRef),
      transaction.get(commissionRef),
      transaction.get(transactionRef),
      transaction.get(commissionPolicyRef),
      transaction.get(customerSettingsRef),
      transaction.get(providerSettingsRef)
    ]);
    if (eventSnapshot.exists) return { status: "duplicate" };

    const eventRecord = {
      eventId: eventKey,
      event,
      orderId,
      paymentId,
      status: "IGNORED",
      processedAt: FieldValue.serverTimestamp()
    };
    if (!orderSnapshot.exists || !quotationSnapshot.exists || !currentBookingSnapshot.exists) {
      transaction.create(eventRef, eventRecord);
      return { status: "ignored" };
    }

    const order = orderSnapshot.data();
    const quotation = quotationSnapshot.data();
    const booking = currentBookingSnapshot.data();
    if (order.orderId !== orderId || order.quotationId !== quotationId
      || order.bookingId !== bookingId || order.userId !== quotation.customerId
      || order.amountPaise !== amountPaise || order.currency !== "INR"
      || Math.round(Number(quotation.grandTotal) * 100) !== amountPaise
      || quotation.bookingId !== bookingId || quotation.status !== "ACCEPTED"
      || quotation.paymentMethod !== "Online" || quotation.paymentStatus !== "UNPAID"
      || (booking.bookingType === "DIRECT"
        && (booking.status !== "ACCEPTED" || booking.acceptedQuotationId !== quotationId
          || booking.paymentMethod !== "Online" || booking.paymentStatus !== "PENDING"
          || booking.amount !== quotation.grandTotal))
      || !["CREATED", "VERIFYING"].includes(order.status)
      || (order.status === "VERIFYING" && order.verificationPaymentId !== paymentId)
      || !categorySnapshot.exists || commissionSnapshot.exists
      || (booking.categoryId && booking.categoryId !== categoryRef.id)
      || (booking.bookingType === "DIRECT" && transactionSnapshot.exists)) {
      transaction.create(eventRef, eventRecord);
      return { status: "ignored" };
    }

    const now = FieldValue.serverTimestamp();
    const commission = buildBookingCommission({
      booking,
      category: { ...categorySnapshot.data(), id: categorySnapshot.id },
      bookingId,
      paymentId,
      amountPaise,
      createdAt: now,
      commissionPolicy: resolveEffectiveCommissionPolicy(commissionPolicySnapshot.data())
    });
    transaction.update(quotationRef, {
      paymentStatus: "PAID",
      paidAt: now,
      updatedAt: now
    });
    if (booking.bookingType === "DIRECT") {
      transaction.update(bookingRef, {
        status: "CONFIRMED",
        paymentStatus: "PAID",
        updatedAt: now
      });
      transaction.create(transactionRef, {
        bookingId,
        quotationId,
        userId: quotation.customerId,
        customerName: booking.customerName,
        providerId: booking.providerId,
        providerName: booking.providerName,
        amount: quotation.grandTotal,
        currency: "INR",
        paymentMethod: "Online",
        gateway: "razorpay",
        status: "PAID",
        categoryId: commission.categoryId,
        serviceCategory: commission.serviceCategory,
        serviceAmount: commission.serviceAmount,
        commissionPercentage: commission.commissionPercentage,
        commissionAmount: commission.commissionAmount,
        providerEarnings: commission.providerEarnings,
        commissionStatus: commission.commissionStatus,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        history: [webhookHistoryEntry("PAYMENT_CAPTURED", paymentId)],
        createdAt: now,
        updatedAt: now
      });
    }
    transaction.create(paymentRef, {
      quotationId,
      bookingId,
      userId: quotation.customerId,
      providerId: quotation.providerId,
      amount: quotation.grandTotal,
      currency: "INR",
      paymentMethod: "Online",
      gateway: "razorpay",
      status: "PAID",
      categoryId: commission.categoryId,
      serviceCategory: commission.serviceCategory,
      serviceAmount: commission.serviceAmount,
      commissionPercentage: commission.commissionPercentage,
      commissionAmount: commission.commissionAmount,
      providerEarnings: commission.providerEarnings,
      commissionStatus: commission.commissionStatus,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      history: [webhookHistoryEntry("PAYMENT_CAPTURED", paymentId)],
      createdAt: now,
      updatedAt: now
    });
    transaction.create(commissionRef, commission);
    transaction.update(orderRef, {
      status: "VERIFIED",
      verificationPaymentId: paymentId,
      verifiedAt: now,
      updatedAt: now
    });
    if (notificationPreferenceEnabled(customerSettingsSnapshot.data(), "Customer", "PAYMENT_COMPLETED")) {
      transaction.create(db.doc(`notifications/PAYMENT_COMPLETED_${paymentId}_${quotation.customerId}`), {
        userId: quotation.customerId,
        title: "Payment completed",
        message: `Payment for quotation ${quotationId} was verified successfully.`,
        type: "PAYMENT_COMPLETED",
        read: false,
        createdAt: now,
        updatedAt: now,
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: quotation.customerId,
        actionUrl: "/customer/quotations.html"
      });
    }
    if (notificationPreferenceEnabled(providerSettingsSnapshot.data(), "Service Provider", "PAYMENT_RECEIVED")) {
      transaction.create(db.doc(`notifications/PAYMENT_RECEIVED_${paymentId}_${quotation.providerId}`), {
        userId: quotation.providerId,
        title: "Payment received",
        message: `Payment of ₹${Number(quotation.grandTotal).toFixed(2)} was received for quotation ${quotationId}.`,
        type: "PAYMENT_RECEIVED",
        read: false,
        createdAt: now,
        updatedAt: now,
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: quotation.customerId,
        actionUrl: "/provider/earnings.html"
      });
    }
    transaction.create(eventRef, { ...eventRecord, status: "PROCESSED" });
    return { status: "processed" };
  });
}
