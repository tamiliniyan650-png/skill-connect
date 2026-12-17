import { formatTime, getSession, getTimeSlotRange, read, weekdayForDate, write } from "./app.js";
import { auth, db } from "./firebase-config.js";
import { getApprovedProvider } from "./providers.js";
import {
  collection, doc, getDoc, onSnapshot, query, runTransaction, serverTimestamp, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const activeStatuses = ["PENDING", "ACCEPTED", "CONFIRMED", "IN_PROGRESS"];
const allowedTransitions = {
  PENDING: ["ACCEPTED", "REJECTED", "CANCELLED"],
  ACCEPTED: ["CONFIRMED", "REJECTED", "CANCELLED", "IN_PROGRESS"],
  CONFIRMED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "DISPUTED"],
  COMPLETED: ["DISPUTED"],
  REJECTED: ["CANCELLED"],
  CANCELLED: [],
  DISPUTED: ["COMPLETED", "CANCELLED"]
};

function currentUser() {
  if (!db || !auth) return Promise.reject(new Error("Firebase is not initialized."));
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      if (user) resolve(user);
      else reject(new Error("Please sign in again before managing bookings."));
    }, error => {
      unsubscribe();
      reject(error);
    });
  });
}

function slotDocumentId(providerId, date, time) {
  return `${providerId}_${date}_${time}`;
}

function legacyTime(value) {
  const match = String(value || "").match(/^(0[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/);
  if (!match) return "";
  const hour = Number(match[1]) % 12 + (match[3] === "PM" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

export async function getAvailableBookingSlots(providerId, date, slots) {
  await currentUser();
  const availability = await Promise.all(slots.map(async slot => {
    const times = [...new Set([slot.start, legacyTime(slot.start)].filter(Boolean))];
    const snapshots = await Promise.all(times.map(time => getDoc(
      doc(db, "bookingSlots", slotDocumentId(providerId, date, time))
    )));
    return {
      ...slot,
      available: !snapshots.some(snapshot => snapshot.exists() && snapshot.data().status === "ACTIVE")
    };
  }));
  return availability.filter(slot => slot.available).map(({ available, ...slot }) => slot);
}

function ensureProviderDateAvailable(provider, weekday, time, endTime) {
  if ((provider.availabilityHolidays || []).includes(weekday)) {
    throw new Error("Provider is unavailable on this day. Please select another day.");
  }
  const availability = Array.isArray(provider.availability) ? provider.availability : [];
  const completeSlots = availability.flatMap(item => {
    const range = getTimeSlotRange(item);
    if (!range) return [];
    return [{ day: typeof item === "string" ? "" : item?.day || "", ...range }];
  });
  if (availability.length && !completeSlots.some(slot =>
    slot.start === time && slot.end === endTime && (!slot.day || slot.day === weekday))) {
    throw new Error(`No time slot from ${time} to ${endTime} is available for ${weekday}.`);
  }
}

export async function createBooking(provider, form) {
  const user = await currentUser();
  const session = getSession();
  if (session?.uid && session.uid !== user.uid) {
    throw new Error("Your signed-in account changed. Refresh the page and try again.");
  }
  const providerId = provider?.uid || provider?.id;
  const approvedProvider = await getApprovedProvider(providerId);
  if (!approvedProvider) throw new Error("This provider is no longer available for bookings.");
  const date = String(form.date || "").trim();
  const time = String(form.time || "").trim().toUpperCase();
  const endTime = String(form.endTime || "").trim().toUpperCase();
  const weekday = weekdayForDate(date);
  const dateParts = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsedDate = dateParts ? new Date(`${date}T00:00:00.000Z`) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime())
    && parsedDate.toISOString().slice(0, 10) === date;
  if (!validDate || !weekday || !/^(0[1-9]|1[0-2]):[0-5]\d (AM|PM)$/.test(time)
    || !/^(0[1-9]|1[0-2]):[0-5]\d (AM|PM)$/.test(endTime)
    || timeInMinutes(endTime) <= timeInMinutes(time)) {
    throw new Error("Choose a valid visit date and time range in HH:MM AM/PM format.");
  }
  ensureProviderDateAvailable(approvedProvider, weekday, time, endTime);
  const address = String(form.address || "").trim();
  const requirements = String(form.requirements || "").trim();
  if (!address || address.length > 500 || !requirements || requirements.length > 1200) {
    throw new Error("Enter a visit address and describe the requested work in at most 1,200 characters.");
  }

  const bookingId = `BK${doc(collection(db, "bookings")).id}`;
  const bookingRef = doc(db, "bookings", bookingId);
  const slotRef = doc(db, "bookingSlots", slotDocumentId(approvedProvider.uid, date, time));
  const legacySlotRef = doc(db, "bookingSlots", slotDocumentId(
    approvedProvider.uid,
    date,
    legacyTime(time)
  ));
  const providerRef = doc(db, "providers", approvedProvider.uid);
  const booking = {
    id: bookingId,
    bookingType: "DIRECT",
    providerId: approvedProvider.uid,
    providerName: approvedProvider.name || approvedProvider.businessName || "Service Provider",
    customerId: user.uid,
    customerName: session?.name || user.displayName || user.email || "Customer",
    amount: 0,
    date,
    time,
    endTime,
    address,
    requirements,
    paymentMethod: "Quotation",
    paymentStatus: "AWAITING_QUOTATION",
    status: "PENDING",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  await runTransaction(db, async transactionWriter => {
    const [slot, legacySlot, providerSnapshot] = await Promise.all([
      transactionWriter.get(slotRef),
      transactionWriter.get(legacySlotRef),
      transactionWriter.get(providerRef)
    ]);
    if (!providerSnapshot.exists()
      || providerSnapshot.data().approvalStatus !== "approved"
      || providerSnapshot.data().verificationStatus !== "verified") {
      throw new Error("This provider is no longer available for bookings.");
    }
    ensureProviderDateAvailable(providerSnapshot.data(), weekday, time, endTime);
    if ([slot, legacySlot].some(snapshot => snapshot.exists() && snapshot.data().status === "ACTIVE")) {
      throw new Error("This provider already has an active booking for the selected date and time.");
    }
    transactionWriter.set(bookingRef, booking);
    transactionWriter.set(slotRef, {
      providerId: booking.providerId,
      bookingId,
      date,
      time,
      endTime,
      status: "ACTIVE",
      updatedAt: serverTimestamp()
    });
  });
  addNotification(approvedProvider.uid, "New visit request", `${booking.customerName} requested a visit to inspect: ${requirements}`, "New booking");
  return booking;
}

function timeInMinutes(value) {
  const [, hour, minute, period] = value.match(/^(0[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/);
  return ((Number(hour) % 12) + (period === "PM" ? 12 : 0)) * 60 + Number(minute);
}

export async function updateBooking(id, status, extra = {}) {
  const user = await currentUser();
  if (!Object.hasOwn(allowedTransitions, status)) throw new Error("Choose a valid booking status.");
  const bookingRef = doc(db, "bookings", id);
  const commissionRef = doc(db, "commissions", `COM${id}`);
  const priorSnapshot = status === "COMPLETED" ? await getDoc(bookingRef) : null;
  if (priorSnapshot && !priorSnapshot.exists()) throw new Error("Booking not found.");
  const rate = priorSnapshot ? Number(priorSnapshot.data().commissionRate) : null;

  return runTransaction(db, async transactionWriter => {
    const currentSnapshot = await transactionWriter.get(bookingRef);
    if (!currentSnapshot.exists()) throw new Error("Booking not found.");
    const current = currentSnapshot.data();
    const isAdminNote = Object.hasOwn(extra, "adminNote");
    if (Object.keys(extra).some(key => key !== "adminNote") || (isAdminNote && String(extra.adminNote).length > 600)) {
      throw new Error("The booking update contains unsupported fields.");
    }
    if (current.status !== status && !allowedTransitions[current.status]?.includes(status)) {
      throw new Error(`Cannot change booking from ${current.status} to ${status}.`);
    }
    if (current.paymentMethod === "Online") {
      if (current.paymentStatus !== "PAID" && !["CANCELLED", "REJECTED"].includes(status)) {
        throw new Error("This online booking must be paid before it can be accepted or completed.");
      }
      if (current.paymentStatus === "PAID" && ["CANCELLED", "REJECTED"].includes(status)) {
        throw new Error("Refund the online payment before cancelling or rejecting this booking.");
      }
    }
    if (current.bookingType === "DIRECT" && status === "CANCELLED"
      && current.paymentStatus === "PAID") {
      throw new Error("Contact support before cancelling a paid direct booking.");
    }
    if (current.bookingType === "DIRECT" && status === "IN_PROGRESS"
      && current.status !== "CONFIRMED") {
      throw new Error("A direct booking can start only after the accepted quotation is confirmed.");
    }
    if (current.status === status && (!isAdminNote || String(extra.adminNote).trim() === (current.adminNote || ""))) {
      throw new Error(`Booking is already ${current.status}.`);
    }
    if (priorSnapshot && (current.service !== priorSnapshot.data().service
      || current.commissionRate !== priorSnapshot.data().commissionRate)) {
      throw new Error("The booking changed while completing it. Refresh and try again.");
    }
    const changedStatus = current.status !== status;
    const releasesSlot = changedStatus && ["CANCELLED", "REJECTED", "COMPLETED"].includes(status);
    const voidsPayment = changedStatus && ["CANCELLED", "REJECTED"].includes(status);
    const transactionRef = doc(db, "transactions", id);
    const slotRef = doc(db, "bookingSlots", slotDocumentId(current.providerId, current.date, current.time));
    const acceptedQuotationRef = current.bookingType === "DIRECT" && status === "CANCELLED"
      && current.acceptedQuotationId
      ? doc(db, "quotations", current.acceptedQuotationId) : null;
    const [paymentSnapshot, slotSnapshot, commissionSnapshot, quotationSnapshot] = await Promise.all([
      transactionWriter.get(transactionRef),
      releasesSlot ? transactionWriter.get(slotRef) : Promise.resolve(null),
      status === "COMPLETED" ? transactionWriter.get(commissionRef) : Promise.resolve(null),
      acceptedQuotationRef ? transactionWriter.get(acceptedQuotationRef) : Promise.resolve(null)
    ]);

    const updatedAt = serverTimestamp();
    const bookingPatch = { status, updatedAt };
    if (isAdminNote) {
      bookingPatch.adminNote = String(extra.adminNote).trim();
      bookingPatch.adminUpdatedBy = user.uid;
    }
    transactionWriter.update(bookingRef, bookingPatch);
    if (acceptedQuotationRef && quotationSnapshot?.exists()
      && quotationSnapshot.data().status === "ACCEPTED"
      && quotationSnapshot.data().paymentStatus !== "PAID") {
      transactionWriter.update(acceptedQuotationRef, {
        status: "CANCELLED",
        updatedAt
      });
    }

    if (releasesSlot && slotSnapshot?.exists()
      && slotSnapshot.data().status === "ACTIVE"
      && slotSnapshot.data().bookingId === id) {
      transactionWriter.set(slotRef, { ...slotSnapshot.data(), status: "RELEASED", updatedAt });
    }
    if (voidsPayment && paymentSnapshot.exists()
      && paymentSnapshot.data().status === "PENDING_COLLECTION") {
      const payment = paymentSnapshot.data();
      transactionWriter.update(transactionRef, {
        status: "VOIDED",
        updatedAt,
        history: [...(Array.isArray(payment.history) ? payment.history : []),
          { action: "VOIDED", by: user.uid, at: new Date().toISOString() }].slice(-25)
      });
    }
    const commissionRateValid = Number.isFinite(rate) && rate >= 0 && rate <= 100;
    if (status === "COMPLETED" && !commissionSnapshot.exists() && commissionRateValid) {
      const commissionAmount = current.amount * rate / 100;
      transactionWriter.set(commissionRef, {
        bookingId: id,
        providerId: current.providerId,
        commissionRate: rate,
        amount: commissionAmount,
        providerAmount: current.amount - commissionAmount,
        status: "PENDING",
        createdAt: updatedAt
      });
    }
    return {
      ...current,
      ...bookingPatch,
      commissionRecorded: status !== "COMPLETED" || commissionSnapshot.exists()
        || commissionRateValid || current.bookingType === "DIRECT"
    };
  });
}

export async function calculateCommission(booking) {
  await currentUser();
  const bookingRef = doc(db, "bookings", booking.id);
  const commissionRef = doc(db, "commissions", `COM${booking.id}`);
  return runTransaction(db, async transactionWriter => {
    const [current, existing] = await Promise.all([
      transactionWriter.get(bookingRef),
      transactionWriter.get(commissionRef)
    ]);
    if (!current.exists() || current.data().status !== "COMPLETED") {
      throw new Error("Commission can only be recorded for a completed booking.");
    }
    if (existing.exists()) return existing.data();
    const data = current.data();
    const rate = Number(data.commissionRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      throw new Error("The booking has no valid commission rate.");
    }
    const commission = {
      bookingId: booking.id,
      providerId: data.providerId,
      commissionRate: rate,
      amount: data.amount * rate / 100,
      providerAmount: data.amount - data.amount * rate / 100,
      status: "PENDING",
      createdAt: serverTimestamp()
    };
    transactionWriter.set(commissionRef, commission);
    return commission;
  });
}

export function watchCustomerBookings(uid, onUpdate, onError = console.error) {
  return watchUserBookings("customerId", uid, onUpdate, onError);
}

export function watchProviderBookings(uid, onUpdate, onError = console.error) {
  return watchUserBookings("providerId", uid, onUpdate, onError);
}

function watchUserBookings(field, uid, onUpdate, onError) {
  if (!auth || !db) {
    onError(new Error("Firebase is not initialized."));
    return () => {};
  }
  let unsubscribeSnapshot = () => {};
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    unsubscribeSnapshot();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match these bookings."));
      return;
    }
    unsubscribeSnapshot = onSnapshot(query(collection(db, "bookings"), where(field, "==", uid)), snapshot => {
      onUpdate(snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))));
    }, onError);
  }, onError);
  return () => {
    unsubscribeAuth();
    unsubscribeSnapshot();
  };
}

export function addNotification(userId, title, message, type = "General") {
  const notifications = read("skillconnect_notifications");
  notifications.unshift({ id: `NT${Date.now()}`, userId, title, message, type, read: false, createdAt: new Date().toISOString() });
  write("skillconnect_notifications", notifications);
}

export { activeStatuses };
