import { createHash } from "node:crypto";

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
  if (paymentOrderQuery.empty) return { status: "unmatched" };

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
  const paymentRef = orderDocument.ref;

  return db.runTransaction(async transaction => {
    const [eventSnapshot, orderSnapshot, bookingSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(eventRef),
      transaction.get(paymentRef),
      transaction.get(bookingRef),
      transaction.get(transactionRef)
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
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        history: [webhookHistoryEntry("PAYMENT_CAPTURED", paymentId)],
        createdAt: now,
        updatedAt: now
      });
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
    transaction.create(eventRef, { ...eventRecord, status: "PROCESSED" });
    return { status: "failed" };
  });
}
