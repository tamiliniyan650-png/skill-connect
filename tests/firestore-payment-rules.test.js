import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDocs,
  getDoc,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch
} from "firebase/firestore";

const projectId = "demo-skillconnect-payment-rules";
let testEnvironment;
let fixtureNumber = 0;

function booking(id, method) {
  return {
    id,
    providerId: "provider-1",
    providerName: "Test Provider",
    customerId: "customer-1",
    customerName: "Test Customer",
    service: "Electrical",
    categoryId: "electrical",
    commissionRate: 10,
    amount: 1250,
    date: "2030-01-02",
    time: "10:00",
    address: "1 Test Street",
    requirements: "",
    paymentMethod: method,
    ...(method === "Online" ? { paymentStatus: "PENDING" } : {}),
    status: "PENDING",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

async function seedRecords() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `customer-${suffix}`;
  const providerId = `provider-${suffix}`;
  const categoryId = `electrical-${suffix}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "providers", providerId), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      }),
      setDoc(doc(db, "categories", categoryId), {
        name: "Electrical",
        commission: 10,
        active: true
      })
    ]);
  });
  return {
    customerId,
    providerId,
    categoryId,
    customerDb: testEnvironment.authenticatedContext(customerId).firestore(),
    providerDb: testEnvironment.authenticatedContext(providerId).firestore()
  };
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

test("online booking creation does not create a transaction before server verification", async () => {
  const fixture = await seedRecords();
  const bookingId = `BK-online-${fixtureNumber}`;
  const slotId = `${fixture.providerId}_2030-01-02_10:00`;
  const batch = writeBatch(fixture.customerDb);
  batch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId
  });
  batch.set(doc(fixture.customerDb, "bookingSlots", slotId), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(batch.commit());
  const paymentSnapshot = await assertSucceeds(
    getDoc(doc(fixture.customerDb, "transactions", bookingId))
  );
  assert.equal(paymentSnapshot.exists(), false);
  await assertFails(getDoc(doc(fixture.customerDb, "paymentOrders", bookingId)));
});

test("commission records are backend-created, immutable, and visible to providers and admins", async () => {
  const fixture = await seedRecords();
  const adminId = `commission-admin-${fixtureNumber}`;
  const commissionId = `COMcommission-${fixtureNumber}`;
  const adminDb = testEnvironment.authenticatedContext(adminId).firestore();
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", adminId), { role: "admin" }),
      setDoc(doc(db, "commissions", commissionId), {
        bookingId: "commission-booking",
        paymentId: "payment-1",
        customerId: fixture.customerId,
        customerName: "Test Customer",
        providerId: fixture.providerId,
        providerName: "Test Provider",
        serviceCategory: "Electrical",
        serviceAmount: 100,
        commissionPercentage: 10,
        commissionAmount: 10,
        providerEarnings: 90,
        paymentStatus: "PAID",
        commissionStatus: "PENDING",
        status: "PENDING",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
      })
    ]);
  });

  await assertSucceeds(getDoc(doc(fixture.providerDb, "commissions", commissionId)));
  await assertSucceeds(getDoc(doc(adminDb, "commissions", commissionId)));
  await assertFails(getDoc(doc(fixture.customerDb, "commissions", commissionId)));
  await assertFails(setDoc(doc(fixture.providerDb, "commissions", `COMprovider-${fixtureNumber}`), {
    bookingId: "forged-booking",
    providerId: fixture.providerId,
    commissionAmount: 100,
    status: "PENDING"
  }));
  await assertFails(updateDoc(doc(fixture.providerDb, "commissions", commissionId), {
    commissionAmount: 1
  }));
  await assertFails(updateDoc(doc(adminDb, "commissions", commissionId), {
    commissionAmount: 1
  }));
  await assertFails(updateDoc(doc(adminDb, "commissions", commissionId), {
    status: "PAID",
    commissionStatus: "PAID",
    payoutId: "payout-1",
    updatedAt: serverTimestamp()
  }));
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), "commissions", commissionId), {
      status: "REFUNDED",
      commissionStatus: "REFUNDED",
      paymentStatus: "REFUNDED",
      updatedAt: Timestamp.now()
    });
  });
  await assertFails(updateDoc(doc(adminDb, "commissions", commissionId), {
    status: "PAID",
    commissionStatus: "PAID",
    payoutId: "payout-2",
    updatedAt: serverTimestamp()
  }));
});

test("providers can manage private payout details but payout records are server-managed", async () => {
  const fixture = await seedRecords();
  const adminId = `payout-admin-${fixtureNumber}`;
  const adminDb = testEnvironment.authenticatedContext(adminId).firestore();
  const payoutId = `payout-${fixtureNumber}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", fixture.providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", adminId), { role: "admin" })
    ]);
  });

  const settingsRef = doc(fixture.providerDb, "providerPayoutSettings", fixture.providerId);
  await assertSucceeds(setDoc(settingsRef, {
    providerId: fixture.providerId,
    paymentMethod: "UPI",
    upiId: "provider@bank",
    updatedAt: serverTimestamp()
  }));
  await assertFails(getDoc(doc(adminDb, "providerPayoutSettings", fixture.providerId)));
  await assertFails(setDoc(doc(fixture.providerDb, "providerPayoutSettings", fixture.providerId), {
    providerId: fixture.providerId,
    paymentMethod: "UPI",
    upiId: "invalid",
    updatedAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(fixture.providerDb, "payouts", payoutId), {
    providerId: fixture.providerId,
    amount: 500,
    status: "PAID"
  }));
  await assertFails(setDoc(doc(adminDb, "payouts", payoutId), {
    providerId: fixture.providerId,
    amount: 500,
    status: "PAID"
  }));
});

test("booking and slot records accept new AM/PM time values", async () => {
  const fixture = await seedRecords();
  const bookingId = `BK-ampm-${fixtureNumber}`;
  const time = "12:05 PM";
  const endTime = "01:00 PM";
  const batch = writeBatch(fixture.customerDb);
  batch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId,
    time,
    endTime
  });
  batch.set(doc(fixture.customerDb, "bookingSlots", `${fixture.providerId}_2030-01-02_${time}`), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time,
    endTime,
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });

  await assertSucceeds(batch.commit());
});

test("booking slot lock must match the saved end time", async () => {
  const fixture = await seedRecords();
  const bookingId = `BK-mismatched-range-${fixtureNumber}`;
  const batch = writeBatch(fixture.customerDb);
  batch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId,
    time: "10:00 AM",
    endTime: "11:00 AM"
  });
  batch.set(doc(fixture.customerDb, "bookingSlots", `${fixture.providerId}_2030-01-02_10:00 AM`), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00 AM",
    endTime: "11:30 AM",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });

  await assertFails(batch.commit());
});

test("customers cannot create bookings on a provider weekday holiday", async () => {
  const fixture = await seedRecords();
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), "providers", fixture.providerId), {
      availabilityHolidays: ["Wednesday"]
    });
  });
  const bookingId = `BK-holiday-${fixtureNumber}`;
  const batch = writeBatch(fixture.customerDb);
  batch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId
  });
  batch.set(doc(fixture.customerDb, "bookingSlots", `${fixture.providerId}_2030-01-02_10:00`), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });

  await assertFails(batch.commit());

  const nonHolidayBookingId = `BK-nonholiday-${fixtureNumber}`;
  const nonHolidayDate = "2030-01-03";
  const nonHolidayBatch = writeBatch(fixture.customerDb);
  nonHolidayBatch.set(doc(fixture.customerDb, "bookings", nonHolidayBookingId), {
    ...booking(nonHolidayBookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId,
    date: nonHolidayDate
  });
  nonHolidayBatch.set(doc(
    fixture.customerDb,
    "bookingSlots",
    `${fixture.providerId}_${nonHolidayDate}_10:00`
  ), {
    providerId: fixture.providerId,
    bookingId: nonHolidayBookingId,
    date: nonHolidayDate,
    time: "10:00",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });

  await assertSucceeds(nonHolidayBatch.commit());
});

test("clients cannot create online transaction records or accept unpaid online bookings", async () => {
  const fixture = await seedRecords();
  const bookingId = `BK-forged-${fixtureNumber}`;
  const slotId = `${fixture.providerId}_2030-01-02_10:00`;
  const customerBatch = writeBatch(fixture.customerDb);
  customerBatch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Online"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId
  });
  customerBatch.set(doc(fixture.customerDb, "bookingSlots", slotId), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(customerBatch.commit());

  await assertFails(setDoc(doc(fixture.customerDb, "transactions", bookingId), {
    bookingId,
    userId: fixture.customerId,
    customerName: "Test Customer",
    providerId: fixture.providerId,
    providerName: "Test Provider",
    amount: 1250,
    currency: "INR",
    paymentMethod: "Online",
    gateway: "razorpay",
    status: "PAID",
    history: [{ action: "PAYMENT_VERIFIED" }],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.providerDb, "bookings", bookingId), {
    status: "ACCEPTED",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.customerDb, "bookings", bookingId), {
    paymentStatus: "PAID",
    updatedAt: serverTimestamp()
  }));
});

test("cash booking and its pending collection ledger remain customer-created", async () => {
  const fixture = await seedRecords();
  const bookingId = `BK-cash-${fixtureNumber}`;
  const slotId = `${fixture.providerId}_2030-01-02_10:00`;
  const batch = writeBatch(fixture.customerDb);
  batch.set(doc(fixture.customerDb, "bookings", bookingId), {
    ...booking(bookingId, "Cash"),
    providerId: fixture.providerId,
    customerId: fixture.customerId,
    categoryId: fixture.categoryId
  });
  batch.set(doc(fixture.customerDb, "transactions", bookingId), {
    bookingId,
    userId: fixture.customerId,
    customerName: "Test Customer",
    providerId: fixture.providerId,
    providerName: "Test Provider",
    amount: 1250,
    currency: "INR",
    paymentMethod: "Cash",
    gateway: "manual",
    status: "PENDING_COLLECTION",
    history: [{ action: "CREATED", by: fixture.customerId, at: new Date().toISOString() }],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.set(doc(fixture.customerDb, "bookingSlots", slotId), {
    providerId: fixture.providerId,
    bookingId,
    date: "2030-01-02",
    time: "10:00",
    status: "ACTIVE",
    updatedAt: serverTimestamp()
  });
  await assertSucceeds(batch.commit());
});

test("featured requests and listing activation are restricted to trusted admin writes", async () => {
  const fixture = await seedRecords();
  const adminId = `featured-admin-${fixtureNumber}`;
  const requestId = `featured-request-${fixtureNumber}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", fixture.providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", adminId), { role: "admin" })
    ]);
  });

  const request = {
    providerId: fixture.providerId,
    providerName: "Test Provider",
    packageId: "FEATURED-30",
    packageName: "Featured for 30 days",
    price: 250,
    durationDays: 30,
    status: "PENDING",
    approvalStatus: "PENDING",
    paymentStatus: "UNPAID",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  await assertFails(setDoc(doc(fixture.providerDb, "featuredRequests", requestId), request));

  const adminDb = testEnvironment.authenticatedContext(adminId).firestore();
  await assertSucceeds(setDoc(doc(adminDb, "featuredRequests", requestId), request));
  await assertSucceeds(getDoc(doc(fixture.providerDb, "featuredRequests", requestId)));
  await assertFails(getDoc(doc(fixture.customerDb, "featuredRequests", requestId)));
  await assertFails(updateDoc(doc(fixture.providerDb, "featuredRequests", requestId), {
    status: "ACTIVE",
    paymentStatus: "PAID",
    updatedAt: serverTimestamp()
  }));

  const listing = {
    providerId: fixture.providerId,
    providerName: "Test Provider",
    requestId,
    packageName: "Featured for 30 days",
    amount: 250,
    paymentStatus: "PAID",
    approvalStatus: "APPROVED",
    status: "ACTIVE",
    startAt: Timestamp.now(),
    expiresAt: Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000)
  };
  await assertFails(setDoc(doc(fixture.providerDb, "featuredListings", fixture.providerId), listing));
  await assertFails(setDoc(doc(adminDb, "featuredListings", fixture.providerId), listing));
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "featuredListings", fixture.providerId), listing);
  });
  await assertSucceeds(getDoc(doc(fixture.customerDb, "featuredListings", fixture.providerId)));
  const activeListings = query(
    collection(fixture.customerDb, "featuredListings"),
    where("status", "==", "ACTIVE"),
    where("expiresAt", ">", Timestamp.now())
  );
  assert.equal((await assertSucceeds(getDocs(activeListings))).size, 1);
});
