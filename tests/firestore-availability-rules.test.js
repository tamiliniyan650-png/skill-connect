import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc
} from "firebase/firestore";

const projectId = "demo-skillconnect-availability-rules";
const providerId = "availability-provider";
let testEnvironment;

before(async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: { rules }
  });
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "providers", providerId), {
        uid: providerId,
        approvalStatus: "pending"
      })
    ]);
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

test("providers can save weekday, start time, and slot label to their profile", async () => {
  const providerDb = testEnvironment.authenticatedContext(providerId).firestore();
  const providerRef = doc(providerDb, "providers", providerId);
  const availability = [{ day: "Monday", start: "09:30 AM", end: "12:30 PM", slot: "Morning appointments" }];

  await assertSucceeds(updateDoc(providerRef, {
    availability,
    availabilityHolidays: ["Friday"]
  }));
  const savedProvider = await assertSucceeds(getDoc(providerRef));
  assert.deepEqual(savedProvider.data().availability, availability);
  assert.deepEqual(savedProvider.data().availabilityHolidays, ["Friday"]);

  const updatedAvailability = [{ day: "Monday", start: "10:00 AM", end: "01:00 PM", slot: "Updated appointments" }];
  await assertSucceeds(updateDoc(providerRef, {
    availability: updatedAvailability,
    availabilityHolidays: ["Tuesday"]
  }));
  const updatedProvider = await assertSucceeds(getDoc(providerRef));
  assert.deepEqual(updatedProvider.data().availability, updatedAvailability);
  assert.deepEqual(updatedProvider.data().availabilityHolidays, ["Tuesday"]);
  await assertSucceeds(updateDoc(providerRef, { availabilityHolidays: [] }));

  const otherDb = testEnvironment.authenticatedContext("another-provider").firestore();
  await assertFails(updateDoc(doc(otherDb, "providers", providerId), {
    availabilityHolidays: ["Friday"]
  }));
  await assertFails(updateDoc(providerRef, { availabilityHolidays: ["Funday"] }));
});
