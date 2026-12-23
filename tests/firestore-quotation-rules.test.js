import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  arrayUnion,
  collection,
  doc,
  getDocs,
  getDoc,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "firebase/firestore";

const projectId = "demo-skillconnect-quotation-rules";
let testEnvironment;
let fixtureNumber = 0;

async function seedFixture() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `quotation-customer-${suffix}`;
  const providerId = `quotation-provider-${suffix}`;
  const bookingId = `BK-quotation-${suffix}`;
  const otherId = `quotation-other-${suffix}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "providers", providerId), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      }),
      setDoc(doc(db, "bookings", bookingId), {
        id: bookingId,
        providerId,
        customerId,
        status: "PENDING"
      })
    ]);
  });
  return {
    customerId,
    providerId,
    bookingId,
    customerDb: testEnvironment.authenticatedContext(customerId).firestore(),
    providerDb: testEnvironment.authenticatedContext(providerId).firestore(),
    otherDb: testEnvironment.authenticatedContext(otherId).firestore()
  };
}

async function seedDirectBooking() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `direct-customer-${suffix}`;
  const providerId = `direct-provider-${suffix}`;
  const bookingId = `BK-direct-${suffix}`;
  const quotationId = `direct-quote-${suffix}`;
  const adminId = `direct-admin-${suffix}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", adminId), { role: "admin" }),
      setDoc(doc(db, "providers", providerId), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      })
    ]);
  });
  const customerDb = testEnvironment.authenticatedContext(customerId).firestore();
  const providerDb = testEnvironment.authenticatedContext(providerId).firestore();
  const adminDb = testEnvironment.authenticatedContext(adminId).firestore();
  const booking = {
    id: bookingId,
    bookingType: "DIRECT",
    providerId,
    providerName: "Direct Provider",
    customerId,
    customerName: "Direct Customer",
    amount: 0,
    date: "2030-01-02",
    time: "10:00",
    endTime: "01:00 PM",
    address: "12 Work Street",
    requirements: "Inspect and repair the kitchen tap",
    paymentMethod: "Quotation",
    paymentStatus: "AWAITING_QUOTATION",
    status: "PENDING",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  const bookingBatch = writeBatch(customerDb);
  bookingBatch.set(doc(customerDb, "bookings", bookingId), booking);
  bookingBatch.set(doc(customerDb, "bookingSlots", `${providerId}_2030-01-02_10:00`), {
    providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00",
    endTime: "01:00 PM",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });
  bookingBatch.set(doc(customerDb, "notifications", `BOOKING_CREATED_${bookingId}_${customerId}_${providerId}`), {
    userId: providerId,
    title: "New booking request",
    message: `${booking.customerName} requested a visit.`,
    type: "BOOKING_CREATED",
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId: bookingId,
    relatedType: "BOOKING",
    actorId: customerId,
    actionUrl: "../provider/appointments.html"
  });
  await assertSucceeds(bookingBatch.commit());
  return {
    customerId,
    providerId,
    adminId,
    bookingId,
    quotationId,
    customerDb,
    providerDb,
    adminDb
  };
}

async function acceptDirectBooking(fixture) {
  const batch = writeBatch(fixture.providerDb);
  batch.update(doc(fixture.providerDb, "bookings", fixture.bookingId), {
    status: "ACCEPTED",
    updatedAt: serverTimestamp()
  });
  batch.set(doc(fixture.providerDb, "notifications", `BOOKING_ACCEPTED_${fixture.bookingId}_${fixture.providerId}`), {
    userId: fixture.customerId,
    title: "Booking accepted",
    message: `Booking ${fixture.bookingId} was accepted.`,
    type: "BOOKING_ACCEPTED",
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId: fixture.bookingId,
    relatedType: "BOOKING",
    actorId: fixture.providerId,
    actionUrl: "../customer/bookings.html"
  });
  await assertSucceeds(batch.commit());
}

async function sendDirectQuotation(fixture, paymentMethod = null) {
  const quotationRef = doc(fixture.providerDb, "quotations", fixture.quotationId);
  const notificationRef = doc(
    fixture.providerDb,
    "notifications",
    `QUOTATION_SENT_${fixture.quotationId}_${fixture.providerId}_${fixture.customerId}`
  );
  const batch = writeBatch(fixture.providerDb);
  batch.set(quotationRef, {
    id: fixture.quotationId,
    bookingId: fixture.bookingId,
    providerId: fixture.providerId,
    providerName: "Direct Provider",
    customerId: fixture.customerId,
    customerName: "Direct Customer",
    items: [{ description: "Replace kitchen tap", unitPrice: 100, amount: 100 }],
    subtotal: 100,
    labourCharge: 20,
    grandTotal: 120,
    status: "SENT",
    paymentStatus: "UNPAID",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.set(notificationRef, {
    userId: fixture.customerId,
    title: "New quotation received",
    message: "A provider sent a quotation.",
    type: "QUOTATION_SENT",
    quotationId: fixture.quotationId,
    bookingId: fixture.bookingId,
    relatedId: fixture.quotationId,
    relatedType: "QUOTATION",
    actorId: fixture.providerId,
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    actionUrl: "../customer/quotations.html"
  });
  await assertSucceeds(batch.commit());

  const response = writeBatch(fixture.customerDb);
  response.update(doc(fixture.customerDb, "quotations", fixture.quotationId), {
    status: "ACCEPTED",
    acceptedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  response.update(doc(fixture.customerDb, "bookings", fixture.bookingId), {
    acceptedQuotationId: fixture.quotationId,
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(response.commit());
  await assertSucceeds(setDoc(doc(
    fixture.customerDb,
    "notifications",
    `QUOTATION_ACCEPTED_${fixture.quotationId}_${fixture.customerId}_${fixture.providerId}`
  ), {
    userId: fixture.providerId,
    title: "Quotation accepted",
    message: "The customer accepted this quotation.",
    type: "QUOTATION_ACCEPTED",
    quotationId: fixture.quotationId,
    bookingId: fixture.bookingId,
    relatedId: fixture.quotationId,
    relatedType: "QUOTATION",
    actorId: fixture.customerId,
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    actionUrl: "../provider/quotations.html"
  }));

  if (paymentMethod) {
    const paymentChoice = writeBatch(fixture.customerDb);
    paymentChoice.update(doc(fixture.customerDb, "quotations", fixture.quotationId), {
      paymentMethod,
      paymentStatus: paymentMethod === "Cash" ? "PENDING_COLLECTION" : "UNPAID",
      updatedAt: serverTimestamp()
    });
    paymentChoice.update(doc(fixture.customerDb, "bookings", fixture.bookingId), {
      status: paymentMethod === "Cash" ? "CONFIRMED" : "ACCEPTED",
      amount: 120,
      paymentMethod,
      paymentStatus: paymentMethod === "Cash" ? "PENDING_COLLECTION" : "PENDING",
      updatedAt: serverTimestamp()
    });
    if (paymentMethod === "Cash") {
      paymentChoice.set(doc(
        fixture.customerDb,
        "notifications",
        `BOOKING_CONFIRMED_${fixture.bookingId}_${fixture.customerId}`
      ), {
        userId: fixture.providerId,
        title: "Booking confirmed",
        message: `Booking ${fixture.bookingId} is confirmed for cash payment.`,
        type: "BOOKING_CONFIRMED",
        read: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        relatedId: fixture.bookingId,
        relatedType: "BOOKING",
        actorId: fixture.customerId,
        actionUrl: "../provider/appointments.html"
      });
      paymentChoice.set(doc(fixture.customerDb, "transactions", fixture.bookingId), {
        bookingId: fixture.bookingId,
        quotationId: fixture.quotationId,
        userId: fixture.customerId,
        customerName: "Direct Customer",
        providerId: fixture.providerId,
        providerName: "Direct Provider",
        amount: 120,
        currency: "INR",
        paymentMethod: "Cash",
        gateway: "manual",
        status: "PENDING_COLLECTION",
        history: [{ action: "CREATED", by: fixture.customerId, at: new Date().toISOString() }],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    await assertSucceeds(paymentChoice.commit());
  }
}

function quotation(fixture, quotationId) {
  return {
    id: quotationId,
    bookingId: fixture.bookingId,
    providerId: fixture.providerId,
    providerName: "Test Provider",
    customerId: fixture.customerId,
    customerName: "Test Customer",
    items: [{
      description: "Install kitchen tap",
      unitPrice: 50,
      amount: 50
    }],
    subtotal: 50,
    labourCharge: 20,
    grandTotal: 70,
    status: "SENT",
    paymentStatus: "UNPAID",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

async function createQuotation(fixture, quotationId) {
  await assertSucceeds(setDoc(
    doc(fixture.providerDb, "quotations", quotationId),
    quotation(fixture, quotationId)
  ));
}

async function respondWithNotification(fixture, quotationId, status) {
  const batch = writeBatch(fixture.customerDb);
  const quotationRef = doc(fixture.customerDb, "quotations", quotationId);
  const notificationType = `QUOTATION_${status}`;
  const notificationRef = doc(
    fixture.customerDb,
    "notifications",
    `${notificationType}_${quotationId}_${fixture.customerId}_${fixture.providerId}`
  );
  const notification = {
    userId: fixture.providerId,
    title: `Quotation ${status.toLowerCase()}`,
    message: `The customer ${status.toLowerCase()} this quotation.`,
    type: notificationType,
    quotationId,
    bookingId: fixture.bookingId,
    relatedId: quotationId,
    relatedType: "QUOTATION",
    actorId: fixture.customerId,
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    actionUrl: "../provider/quotations.html"
  };
  batch.update(quotationRef, {
    status,
    ...(status === "ACCEPTED" ? { acceptedAt: serverTimestamp() } : { rejectedAt: serverTimestamp() }),
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(batch.commit());
  await assertSucceeds(setDoc(notificationRef, notification));
}

before(async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: { rules }
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

test("providers can send linked quotations and only participants can read them", async () => {
  const fixture = await seedFixture();
  const quotationId = `quote-${fixtureNumber}`;
  const notificationId = `QUOTATION_SENT_${quotationId}_${fixture.providerId}_${fixture.customerId}`;
  const batch = writeBatch(fixture.providerDb);
  batch.set(doc(fixture.providerDb, "quotations", quotationId), quotation(fixture, quotationId));
  batch.set(doc(fixture.providerDb, "notifications", notificationId), {
    userId: fixture.customerId,
    title: "New quotation received",
    message: "A provider sent a quotation.",
    type: "QUOTATION_SENT",
    quotationId,
    bookingId: fixture.bookingId,
    relatedId: quotationId,
    relatedType: "QUOTATION",
    actorId: fixture.providerId,
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    actionUrl: "../customer/quotations.html"
  });
  await assertSucceeds(batch.commit());
  const quoteSnapshot = await assertSucceeds(getDoc(doc(fixture.customerDb, "quotations", quotationId)));
  assert.equal(quoteSnapshot.data().items[0].amount, quoteSnapshot.data().items[0].unitPrice);
  assert.equal("quantity" in quoteSnapshot.data().items[0], false);
  await assertSucceeds(getDoc(doc(fixture.providerDb, "quotations", quotationId)));
  await assertSucceeds(getDocs(query(
    collection(fixture.customerDb, "quotations"),
    where("customerId", "==", fixture.customerId)
  )));
  await assertSucceeds(getDocs(query(
    collection(fixture.providerDb, "quotations"),
    where("providerId", "==", fixture.providerId)
  )));
  await assertFails(getDoc(doc(fixture.otherDb, "quotations", quotationId)));
  await assertFails(getDoc(doc(fixture.otherDb, "notifications", notificationId)));
});

test("quotation items require amount to match unit price and reject quantity fields", async () => {
  const fixture = await seedFixture();
  const invalidTotalId = `quote-invalid-amount-${fixtureNumber}`;
  await assertFails(setDoc(
    doc(fixture.providerDb, "quotations", invalidTotalId),
    {
      ...quotation(fixture, invalidTotalId),
      items: [{ description: "Install kitchen tap", unitPrice: 50, amount: 100 }],
      subtotal: 100,
      grandTotal: 120
    }
  ));
  const legacyShapeId = `quote-with-quantity-${fixtureNumber}`;
  await assertFails(setDoc(
    doc(fixture.providerDb, "quotations", legacyShapeId),
    {
      ...quotation(fixture, legacyShapeId),
      items: [{ description: "Install kitchen tap", quantity: 2, unitPrice: 50, amount: 50 }]
    }
  ));
});

test("customers can accept and choose online payment but cannot mark a quote paid", async () => {
  const fixture = await seedFixture();
  const quotationId = `quote-${fixtureNumber}`;
  await createQuotation(fixture, quotationId);
  await respondWithNotification(fixture, quotationId, "ACCEPTED");

  const quoteRef = doc(fixture.customerDb, "quotations", quotationId);
  await assertFails(setDoc(doc(fixture.otherDb, "quotations", quotationId), quotation(fixture, quotationId)));
  await assertFails(setDoc(doc(fixture.customerDb, "quotations", `unlinked-${quotationId}`), {
    ...quotation(fixture, `unlinked-${quotationId}`),
    bookingId: "BK-not-owned"
  }));
  await assertFails(setDoc(doc(fixture.customerDb, "quotations", `wrong-party-${quotationId}`), {
    ...quotation(fixture, `wrong-party-${quotationId}`),
    providerId: fixture.customerId
  }));
  await assertFails(updateDoc(quoteRef, {
    paymentMethod: "Online",
    paymentStatus: "PAID",
    updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(quoteRef, {
    paymentMethod: "Online",
    paymentStatus: "UNPAID",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.providerDb, "quotations", quotationId), {
    grandTotal: 1,
    updatedAt: serverTimestamp()
  }));
});

test("customers can reject quotations or choose cash, but cannot alter sent totals", async () => {
  const rejectFixture = await seedFixture();
  const rejectedId = `quote-rejected-${fixtureNumber}`;
  await createQuotation(rejectFixture, rejectedId);
  await respondWithNotification(rejectFixture, rejectedId, "REJECTED");
  await assertFails(updateDoc(doc(rejectFixture.customerDb, "quotations", rejectedId), {
    paymentMethod: "Cash",
    paymentStatus: "PENDING_COLLECTION",
    updatedAt: serverTimestamp()
  }));

  const cashFixture = await seedFixture();
  const cashId = `quote-cash-${fixtureNumber}`;
  await createQuotation(cashFixture, cashId);
  await respondWithNotification(cashFixture, cashId, "ACCEPTED");
  const cashQuoteRef = doc(cashFixture.customerDb, "quotations", cashId);
  await assertSucceeds(updateDoc(cashQuoteRef, {
    paymentMethod: "Cash",
    paymentStatus: "PENDING_COLLECTION",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(cashQuoteRef, {
    grandTotal: 1,
    updatedAt: serverTimestamp()
  }));
});

test("direct booking works without service or category records and cash collection synchronizes statuses", async () => {
  const fixture = await seedDirectBooking();
  await acceptDirectBooking(fixture);
  await sendDirectQuotation(fixture, "Cash");

  const customerQuote = doc(fixture.customerDb, "quotations", fixture.quotationId);
  const customerBooking = doc(fixture.customerDb, "bookings", fixture.bookingId);
  const adminPayment = writeBatch(fixture.adminDb);
  adminPayment.update(doc(fixture.adminDb, "transactions", fixture.bookingId), {
    status: "PAID",
    updatedAt: serverTimestamp(),
    history: arrayUnion({
      action: "CASH_COLLECTION_RECORDED",
      by: fixture.adminId,
      at: new Date().toISOString()
    })
  });
  adminPayment.update(doc(fixture.adminDb, "bookings", fixture.bookingId), {
    paymentStatus: "PAID",
    updatedAt: serverTimestamp()
  });
  adminPayment.update(doc(fixture.adminDb, "quotations", fixture.quotationId), {
    paymentStatus: "PAID",
    paidAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(adminPayment.commit());

  const [quoteSnapshot, bookingSnapshot] = await Promise.all([
    assertSucceeds(getDoc(customerQuote)),
    assertSucceeds(getDoc(customerBooking))
  ]);
  assert.equal(quoteSnapshot.data().labourCharge, 20);
  assert.equal(quoteSnapshot.data().grandTotal, 120);
  assert.equal(quoteSnapshot.data().paymentStatus, "PAID");
  assert.equal(bookingSnapshot.data().amount, 120);
  assert.equal(bookingSnapshot.data().status, "CONFIRMED");
  assert.equal(bookingSnapshot.data().paymentStatus, "PAID");
});

test("direct online payment remains pending until trusted verification", async () => {
  const fixture = await seedDirectBooking();
  await acceptDirectBooking(fixture);
  await sendDirectQuotation(fixture, "Online");
  await assertFails(updateDoc(doc(fixture.customerDb, "bookings", fixture.bookingId), {
    paymentStatus: "PAID",
    status: "CONFIRMED",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.customerDb, "quotations", fixture.quotationId), {
    paymentStatus: "PAID",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.providerDb, "bookings", fixture.bookingId), {
    status: "IN_PROGRESS",
    updatedAt: serverTimestamp()
  }));
});
