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
  updateDoc,
  writeBatch
} from "firebase/firestore";

const projectId = "demo-skillconnect-service-rules";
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
      setDoc(doc(db, "users", "provider-service-test"), { role: "Service Provider" }),
      setDoc(doc(db, "providers", "provider-service-test"), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      }),
      setDoc(doc(db, "services", "legacy-service-test"), {
        providerId: "provider-service-test",
        name: "Existing listing",
        description: "Preserved legacy record"
      })
    ]);
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

test("legacy service records remain readable but cannot be created, changed, or deleted", async () => {
  const db = testEnvironment.authenticatedContext("provider-service-test").firestore();
  const legacyRecord = doc(db, "services", "legacy-service-test");

  const snapshot = await assertSucceeds(getDoc(legacyRecord));
  assert.equal(snapshot.data().name, "Existing listing");
  await assertFails(setDoc(doc(db, "services", "new-service-test"), {
    providerId: "provider-service-test",
    name: "New listing"
  }));
  await assertFails(updateDoc(legacyRecord, { name: "Changed listing" }));
  await assertFails(deleteDoc(legacyRecord));
});

test("new provider profiles do not require or accept a service field", async () => {
  const uid = "provider-without-service-field";
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "users", uid), {
      uid,
      role: "Service Provider"
    });
  });
  const db = testEnvironment.authenticatedContext(uid).firestore();
  const provider = {
    uid,
    name: "Test Provider",
    email: "provider@example.test",
    approvalStatus: "pending",
    active: true,
    createdAt: serverTimestamp()
  };
  const batch = writeBatch(db);
  batch.set(doc(db, "providers", uid), provider);
  await assertSucceeds(batch.commit());

  const anotherUid = "provider-with-service-field";
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "users", anotherUid), {
      uid: anotherUid,
      role: "Service Provider"
    });
  });
  const anotherDb = testEnvironment.authenticatedContext(anotherUid).firestore();
  await assertFails(setDoc(doc(anotherDb, "providers", anotherUid), {
    ...provider,
    uid: anotherUid,
    service: "Old listing field"
  }));
});
