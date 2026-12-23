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
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "firebase/firestore";

const projectId = "demo-skillconnect-notification-rules";
let testEnvironment;
let fixtureNumber = 0;

async function seedFixture() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `notice-customer-${suffix}`;
  const providerId = `notice-provider-${suffix}`;
  const otherId = `notice-other-${suffix}`;
  const bookingId = `BK-notice-${suffix}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", otherId), { role: "Customer" }),
      setDoc(doc(db, "providers", providerId), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      }),
      setDoc(doc(db, "bookings", bookingId), {
        id: bookingId,
        customerId,
        providerId,
        status: "PENDING"
      })
    ]);
  });
  return {
    customerId,
    providerId,
    otherId,
    bookingId,
    customerDb: testEnvironment.authenticatedContext(customerId).firestore(),
    providerDb: testEnvironment.authenticatedContext(providerId).firestore(),
    otherDb: testEnvironment.authenticatedContext(otherId).firestore()
  };
}

function notification(userId, actorId, relatedId, type = "BOOKING_CREATED") {
  return {
    userId,
    title: "Booking update",
    message: "There is an update for this booking.",
    type,
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId,
    relatedType: "BOOKING",
    actorId,
    actionUrl: "../provider/appointments.html"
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

test("notification reads and updates are limited to the owner and read fields", async () => {
  const fixture = await seedFixture();
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "notifications", "customer-notice"), {
        ...notification(fixture.customerId, fixture.providerId, fixture.bookingId, "BOOKING_ACCEPTED"),
        userId: fixture.customerId
      }),
      setDoc(doc(db, "notifications", "provider-notice"), {
        ...notification(fixture.providerId, fixture.customerId, fixture.bookingId),
        userId: fixture.providerId
      })
    ]);
  });

  await assertSucceeds(getDoc(doc(fixture.customerDb, "notifications", "customer-notice")));
  await assertSucceeds(getDoc(doc(fixture.providerDb, "notifications", "provider-notice")));
  await assertFails(getDoc(doc(fixture.customerDb, "notifications", "provider-notice")));
  await assertFails(getDoc(doc(fixture.providerDb, "notifications", "customer-notice")));
  await assertFails(getDoc(doc(fixture.otherDb, "notifications", "customer-notice")));

  const providerNotifications = await getDocs(query(
    collection(fixture.providerDb, "notifications"),
    where("userId", "==", fixture.providerId)
  ));
  assert.deepEqual(providerNotifications.docs.map(item => item.id), ["provider-notice"]);

  const customerNotifications = await getDocs(query(
    collection(fixture.customerDb, "notifications"),
    where("userId", "==", fixture.customerId)
  ));
  assert.deepEqual(customerNotifications.docs.map(item => item.id), ["customer-notice"]);

  await assertFails(getDocs(query(
    collection(fixture.customerDb, "notifications"),
    where("userId", "==", fixture.providerId)
  )));

  await assertSucceeds(updateDoc(doc(fixture.customerDb, "notifications", "customer-notice"), {
    read: true,
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.customerDb, "notifications", "customer-notice"), {
    title: "Changed content",
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(fixture.customerDb, "notifications", "customer-notice"), {
    userId: fixture.otherId,
    updatedAt: serverTimestamp()
  }));
});

test("booking notifications require a booking participant and correct recipient", async () => {
  const fixture = await seedFixture();
  const validRef = doc(fixture.customerDb, "notifications", `BOOKING_CREATED_${fixture.bookingId}_${fixture.customerId}_${fixture.providerId}`);
  const validBatch = writeBatch(fixture.customerDb);
  validBatch.set(validRef, notification(fixture.providerId, fixture.customerId, fixture.bookingId));
  await assertSucceeds(validBatch.commit());

  await assertFails(setDoc(
    doc(fixture.customerDb, "notifications", "arbitrary-customer-recipient"),
    notification(fixture.otherId, fixture.customerId, fixture.bookingId)
  ));
  await assertFails(setDoc(
    doc(fixture.providerDb, "notifications", "forged-event"),
    notification(fixture.customerId, fixture.providerId, fixture.bookingId)
  ));
  await assertFails(setDoc(
    doc(fixture.customerDb, "notifications", "forged-chat"),
    notification(fixture.providerId, fixture.customerId, fixture.bookingId, "CHAT_MESSAGE")
  ));
});
