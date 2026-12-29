import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc
} from "firebase/firestore";

const projectId = "demo-skillconnect-settings-rules";
let testEnvironment;
let fixtureNumber = 0;

async function seedFixture() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `settings-customer-${suffix}`;
  const providerId = `settings-provider-${suffix}`;
  const otherId = `settings-other-${suffix}`;
  const adminId = `settings-admin-${suffix}`;
  const bookingId = `BK-settings-${suffix}`;
  const pendingBookingId = `BK-settings-pending-${suffix}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", otherId), { role: "Customer" }),
      setDoc(doc(db, "users", adminId), { role: "Administrator" }),
      setDoc(doc(db, "providers", providerId), {
        uid: providerId,
        approvalStatus: "pending",
        verificationStatus: "pending"
      }),
      setDoc(doc(db, "bookings", bookingId), {
        id: bookingId,
        customerId,
        providerId,
        status: "COMPLETED"
      }),
      setDoc(doc(db, "bookings", pendingBookingId), {
        id: pendingBookingId,
        customerId,
        providerId,
        status: "PENDING"
      }),
      setDoc(doc(db, "platformSettings", "general"), { websiteName: "SkillConnect" }),
      setDoc(doc(db, "platformAnnouncements", "visible"), {
        visible: true,
        title: "Platform update"
      }),
      setDoc(doc(db, "platformAnnouncements", "hidden"), {
        visible: false,
        title: "Internal draft"
      }),
      setDoc(doc(db, "accountDeletionRequests", customerId), { status: "PENDING" })
    ]);
  });
  return {
    customerId,
    providerId,
    otherId,
    adminId,
    bookingId,
    pendingBookingId,
    customerDb: testEnvironment.authenticatedContext(customerId).firestore(),
    providerDb: testEnvironment.authenticatedContext(providerId).firestore(),
    otherDb: testEnvironment.authenticatedContext(otherId).firestore(),
    adminDb: testEnvironment.authenticatedContext(adminId).firestore()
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

test("settings and saved addresses are limited to the owning role and account", async () => {
  const fixture = await seedFixture();
  const customerSettings = doc(fixture.customerDb, "userSettings", fixture.customerId);
  const providerSettings = doc(fixture.providerDb, "providerSettings", fixture.providerId);
  await assertSucceeds(setDoc(customerSettings, {
    uid: fixture.customerId,
    notificationPreferences: { reviewReminders: false },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }));
  await assertSucceeds(setDoc(providerSettings, {
    uid: fixture.providerId,
    notificationPreferences: { customerReviews: false },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }));
  await assertFails(getDoc(doc(fixture.otherDb, "userSettings", fixture.customerId)));
  await assertFails(setDoc(doc(fixture.otherDb, "userSettings", fixture.customerId), {
    uid: fixture.customerId,
    updatedAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(fixture.customerDb, "providerSettings", fixture.customerId), {
    uid: fixture.customerId,
    updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(customerSettings, {
    notificationPreferences: { reviewReminders: "disabled" },
    updatedAt: serverTimestamp()
  }));

  const address = doc(fixture.customerDb, "customerAddresses", fixture.customerId, "items", "home");
  await assertSucceeds(setDoc(address, {
    label: "Home",
    fullAddress: "10 Example Street",
    city: "Chennai",
    state: "Tamil Nadu",
    postalCode: "600001",
    landmark: "",
    isDefault: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }));
  await assertFails(getDoc(doc(fixture.otherDb, "customerAddresses", fixture.customerId, "items", "home")));
  await assertFails(deleteDoc(doc(fixture.otherDb, "customerAddresses", fixture.customerId, "items", "home")));
});

test("admin settings and deletion requests are admin-only and announcements are public-facing", async () => {
  const fixture = await seedFixture();
  await assertSucceeds(getDoc(doc(fixture.adminDb, "platformSettings", "general")));
  await assertFails(getDoc(doc(fixture.customerDb, "platformSettings", "general")));
  await assertFails(setDoc(doc(fixture.adminDb, "platformSettings", "general"), { websiteName: "Changed" }));
  await assertSucceeds(getDoc(doc(fixture.customerDb, "platformAnnouncements", "visible")));
  await assertFails(getDoc(doc(fixture.customerDb, "platformAnnouncements", "hidden")));
  await assertSucceeds(getDoc(doc(fixture.customerDb, "accountDeletionRequests", fixture.customerId)));
  await assertFails(getDoc(doc(fixture.otherDb, "accountDeletionRequests", fixture.customerId)));
  await assertSucceeds(getDoc(doc(fixture.adminDb, "accountDeletionRequests", fixture.customerId)));
});

test("disabled notification preferences reject client notification writes", async () => {
  const fixture = await seedFixture();
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "userSettings", fixture.customerId), {
      uid: fixture.customerId,
      notificationPreferences: { bookingConfirmations: false }
      }),
      updateDoc(doc(db, "bookings", fixture.bookingId), { status: "CONFIRMED" })
    ]);
  });
  const notification = {
    userId: fixture.customerId,
    title: "Booking confirmed",
    message: "The booking is confirmed.",
    type: "BOOKING_CONFIRMED",
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId: fixture.bookingId,
    relatedType: "BOOKING",
    actorId: fixture.providerId,
    actionUrl: "../customer/bookings.html"
  };
  await assertFails(setDoc(
    doc(fixture.providerDb, "notifications", `BOOKING_CONFIRMED_${fixture.bookingId}_${fixture.providerId}`),
    notification
  ));
});

test("only the customer can review their own completed booking once", async () => {
  const fixture = await seedFixture();
  const review = {
    bookingId: fixture.bookingId,
    customerId: fixture.customerId,
    customerName: "Customer",
    providerId: fixture.providerId,
    providerName: "Provider",
    category: "Repairs",
    rating: 5,
    review: "Great service.",
    createdAt: serverTimestamp()
  };
  const reviewRef = doc(fixture.customerDb, "reviews", `REV_${fixture.bookingId}`);
  await assertSucceeds(setDoc(reviewRef, review));
  await assertFails(setDoc(reviewRef, review));
  await assertFails(setDoc(doc(fixture.otherDb, "reviews", "REV_fake"), {
    ...review,
    bookingId: fixture.bookingId,
    customerId: fixture.otherId
  }));
  await assertFails(setDoc(doc(fixture.customerDb, "reviews", `REV_${fixture.pendingBookingId}`), {
    ...review,
    bookingId: fixture.pendingBookingId
  }));
});
