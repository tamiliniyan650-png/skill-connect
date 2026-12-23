import { auth, db } from "./firebase-config.js";
import { collectQuotationOnlinePayment } from "./payments.js";
import {
  collection, doc, onSnapshot, query, runTransaction, serverTimestamp,
  setDoc, where, writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const activeBookingStatuses = ["PENDING", "ACCEPTED", "CONFIRMED", "IN_PROGRESS"];
const maximumItems = 20;
const maximumTotalPaise = 1000000000;

async function currentUser(expectedUid) {
  if (!auth || !db) throw new Error("Firebase is not initialized.");
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before managing quotations.");
  if (expectedUid && user.uid !== expectedUid) {
    throw new Error("The signed-in account does not match this quotation.");
  }
  return user;
}

function normalizeQuotation(items, labourCharge) {
  if (!Array.isArray(items) || items.length < 1 || items.length > maximumItems) {
    throw new Error(`Add between 1 and ${maximumItems} work items.`);
  }
  let subtotalPaise = 0;
  const normalized = items.map(item => {
    const description = String(item.description || "").trim();
    const unitPricePaise = Math.round(Number(item.unitPrice) * 100);
    if (!description || description.length > 300
      || item.unitPrice === "" || item.unitPrice === null || item.unitPrice === undefined
      || !Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0
      || unitPricePaise > maximumTotalPaise) {
      throw new Error("Each work item needs a description and valid unit price.");
    }
    const amountPaise = unitPricePaise;
    if (!Number.isSafeInteger(amountPaise) || amountPaise < 0
      || amountPaise > maximumTotalPaise) {
      throw new Error("A work item amount is outside the supported range.");
    }
    subtotalPaise += amountPaise;
    return {
      description,
      unitPrice: unitPricePaise / 100,
      amount: amountPaise / 100
    };
  });
  const labourChargePaise = Math.round(Number(labourCharge) * 100);
  const grandTotalPaise = subtotalPaise + labourChargePaise;
  if (!Number.isSafeInteger(labourChargePaise) || labourChargePaise < 0
    || labourChargePaise > maximumTotalPaise
    || !Number.isSafeInteger(grandTotalPaise) || grandTotalPaise < 100
    || grandTotalPaise > maximumTotalPaise) {
    throw new Error("The quotation total must be between ₹1 and ₹1,00,00,000.");
  }
  return {
    items: normalized,
    subtotal: subtotalPaise / 100,
    labourCharge: labourChargePaise / 100,
    grandTotal: grandTotalPaise / 100
  };
}

export async function sendQuotation(booking, items, labourCharge = 0) {
  const user = await currentUser(booking?.providerId);
  if (!booking?.id || !booking.customerId || !activeBookingStatuses.includes(booking.status)) {
    throw new Error("Choose an active booking or request for this quotation.");
  }
  if (booking.bookingType === "DIRECT" && booking.status !== "ACCEPTED") {
    throw new Error("Accept the visit request before sending a quotation.");
  }
  const {
    items: normalizedItems,
    subtotal,
    labourCharge: normalizedLabourCharge,
    grandTotal
  } = normalizeQuotation(items, labourCharge);
  const quotationRef = doc(collection(db, "quotations"));
  const notificationRef = doc(
    db,
    "notifications",
    `QUOTATION_SENT_${quotationRef.id}_${user.uid}_${booking.customerId}`
  );
  const now = serverTimestamp();
  const providerName = String(booking.providerName || "Service Provider").trim().slice(0, 120);
  const customerName = String(booking.customerName || "Customer").trim().slice(0, 120);
  const batch = writeBatch(db);
  batch.set(quotationRef, {
    id: quotationRef.id,
    bookingId: booking.id,
    providerId: user.uid,
    providerName,
    customerId: booking.customerId,
    customerName,
    items: normalizedItems,
    subtotal,
    labourCharge: normalizedLabourCharge,
    grandTotal,
    status: "SENT",
    paymentStatus: "UNPAID",
    createdAt: now,
    updatedAt: now
  });
  batch.set(notificationRef, {
    userId: booking.customerId,
    title: "New quotation received",
    message: `${providerName} sent you a quotation for booking ${booking.id}.`,
    type: "QUOTATION_SENT",
    read: false,
    createdAt: now,
    updatedAt: now,
    relatedId: quotationRef.id,
    relatedType: "QUOTATION",
    quotationId: quotationRef.id,
    bookingId: booking.id,
    actorId: user.uid,
    actionUrl: "../customer/quotations.html"
  });
  await batch.commit();
  return quotationRef.id;
}

export async function respondToQuotation(quotationId, response) {
  const user = await currentUser();
  if (!quotationId || !["ACCEPTED", "REJECTED"].includes(response)) {
    throw new Error("Choose whether to accept or reject this quotation.");
  }
  const quotationRef = doc(db, "quotations", quotationId);
  const notification = await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(quotationRef);
    if (!snapshot.exists()) throw new Error("This quotation is no longer available.");
    const quotation = snapshot.data();
    if (quotation.customerId !== user.uid || quotation.status !== "SENT") {
      throw new Error("This quotation has already been answered or is not yours.");
    }
    const bookingRef = doc(db, "bookings", quotation.bookingId);
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists()) throw new Error("The booking linked to this quotation is unavailable.");
    const booking = bookingSnapshot.data();
    if (response === "ACCEPTED" && booking.bookingType === "DIRECT"
      && (booking.status !== "ACCEPTED" || booking.paymentMethod !== "Quotation"
        || booking.paymentStatus !== "AWAITING_QUOTATION" || booking.acceptedQuotationId)) {
      throw new Error("This visit is no longer available to accept a quotation.");
    }
    const now = serverTimestamp();
    transaction.update(quotationRef, {
      status: response,
      ...(response === "ACCEPTED" ? { acceptedAt: now } : { rejectedAt: now }),
      updatedAt: now
    });
    if (response === "ACCEPTED" && booking.bookingType === "DIRECT") {
      transaction.update(bookingRef, {
        acceptedQuotationId: quotationId,
        updatedAt: now
      });
    }
    const notificationRef = doc(
      db,
      "notifications",
      `QUOTATION_${response}_${quotationId}_${user.uid}_${quotation.providerId}`
    );
    return {
      ref: notificationRef,
      data: {
      userId: quotation.providerId,
      title: response === "ACCEPTED" ? "Quotation accepted" : "Quotation rejected",
      message: `${quotation.customerName} ${response.toLowerCase()} your quotation for booking ${quotation.bookingId}.`,
      type: `QUOTATION_${response}`,
      read: false,
      createdAt: now,
      updatedAt: now,
      relatedId: quotationId,
      relatedType: "QUOTATION",
      quotationId,
      bookingId: quotation.bookingId,
      actorId: user.uid,
      actionUrl: "../provider/quotations.html"
      }
    };
  });
  try {
    await setDoc(notification.ref, notification.data);
  } catch (error) {
    console.error("Quotation response saved, but its notification could not be written:", error);
    throw new Error("Your quotation response was saved, but the provider could not be notified. Refresh before trying again.");
  }
}

export async function chooseQuotationPayment(quotation, paymentMethod) {
  const user = await currentUser(quotation?.customerId);
  if (!quotation?.id || !["Cash", "Online"].includes(paymentMethod)) {
    throw new Error("Choose Cash or Razorpay for this accepted quotation.");
  }
  if (quotation.paymentMethod && quotation.paymentMethod !== paymentMethod) {
    throw new Error("The payment method has already been selected for this quotation.");
  }
  if (quotation.paymentMethod === paymentMethod) return;
  const quotationRef = doc(db, "quotations", quotation.id);
  await runTransaction(db, async transaction => {
    const quotationSnapshot = await transaction.get(quotationRef);
    if (!quotationSnapshot.exists()) throw new Error("This quotation is no longer available.");
    const currentQuotation = quotationSnapshot.data();
    if (currentQuotation.customerId !== user.uid || currentQuotation.status !== "ACCEPTED"
      || currentQuotation.paymentStatus !== "UNPAID" || currentQuotation.paymentMethod) {
      throw new Error("This quotation is no longer awaiting a payment choice.");
    }

    const bookingRef = doc(db, "bookings", currentQuotation.bookingId);
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists()) throw new Error("The booking linked to this quotation is unavailable.");
    const booking = bookingSnapshot.data();
    if (booking.bookingType === "DIRECT") {
      const ledgerRef = doc(db, "transactions", booking.id);
      const ledgerSnapshot = await transaction.get(ledgerRef);
      if (booking.customerId !== user.uid || booking.providerId !== currentQuotation.providerId
        || booking.status !== "ACCEPTED" || booking.acceptedQuotationId !== quotation.id
        || booking.paymentMethod !== "Quotation"
        || booking.paymentStatus !== "AWAITING_QUOTATION" || ledgerSnapshot.exists()) {
        throw new Error("This direct booking is no longer awaiting an accepted quotation.");
      }

      const now = serverTimestamp();
      transaction.update(bookingRef, {
        status: paymentMethod === "Cash" ? "CONFIRMED" : "ACCEPTED",
        amount: currentQuotation.grandTotal,
        acceptedQuotationId: quotation.id,
        paymentMethod,
        paymentStatus: paymentMethod === "Cash" ? "PENDING_COLLECTION" : "PENDING",
        updatedAt: now
      });
      if (paymentMethod === "Cash") {
        transaction.set(doc(
          db,
          "notifications",
          `BOOKING_CONFIRMED_${booking.id}_${user.uid}`
        ), {
          userId: booking.providerId,
          title: "Booking confirmed",
          message: `Booking ${booking.id} is confirmed for cash payment.`,
          type: "BOOKING_CONFIRMED",
          read: false,
          createdAt: now,
          updatedAt: now,
          relatedId: booking.id,
          relatedType: "BOOKING",
          actorId: user.uid,
          actionUrl: "../provider/appointments.html"
        });
        transaction.set(ledgerRef, {
          bookingId: booking.id,
          quotationId: quotation.id,
          userId: user.uid,
          customerName: booking.customerName,
          providerId: booking.providerId,
          providerName: booking.providerName,
          amount: currentQuotation.grandTotal,
          currency: "INR",
          paymentMethod: "Cash",
          gateway: "manual",
          status: "PENDING_COLLECTION",
          history: [{ action: "CREATED", by: user.uid, at: new Date().toISOString() }],
          createdAt: now,
          updatedAt: now
        });
      }
    }
    transaction.update(quotationRef, {
      paymentMethod,
      paymentStatus: paymentMethod === "Cash" ? "PENDING_COLLECTION" : "UNPAID",
      updatedAt: serverTimestamp()
    });
  });
}

export async function payQuotationOnline(quotation) {
  const user = await currentUser(quotation?.customerId);
  if (!quotation?.id || quotation.status !== "ACCEPTED"
    || quotation.paymentStatus === "PAID") {
    throw new Error("Only an accepted, unpaid quotation can be paid online.");
  }
  if (quotation.paymentMethod === "Cash") {
    throw new Error("Cash was already selected for this quotation.");
  }
  if (!quotation.paymentMethod) await chooseQuotationPayment(quotation, "Online");
  return collectQuotationOnlinePayment(quotation);
}

export function watchCustomerQuotations(uid, onUpdate, onError = console.error) {
  return watchQuotations("customerId", uid, onUpdate, onError);
}

export function watchProviderQuotations(uid, onUpdate, onError = console.error) {
  return watchQuotations("providerId", uid, onUpdate, onError);
}

function watchQuotations(field, uid, onUpdate, onError) {
  if (!auth || !db) {
    onError(new Error("Firebase is not initialized."));
    return () => {};
  }
  let unsubscribeSnapshot = () => {};
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    unsubscribeSnapshot();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match these quotations."));
      return;
    }
    unsubscribeSnapshot = onSnapshot(
      query(collection(db, "quotations"), where(field, "==", uid)),
      snapshot => onUpdate(snapshot.docs.map(item => ({
        ...item.data(),
        id: item.id
      })).sort((a, b) => {
        const aTime = a.createdAt?.toMillis?.() || 0;
        const bTime = b.createdAt?.toMillis?.() || 0;
        return bTime - aTime;
      })),
      onError
    );
  }, onError);
  return () => {
    unsubscribeAuth();
    unsubscribeSnapshot();
  };
}
