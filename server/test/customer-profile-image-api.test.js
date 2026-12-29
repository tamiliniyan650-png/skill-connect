import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

process.env.NODE_ENV = "test";
process.env.GCLOUD_PROJECT = "demo-skillconnect-server-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= "127.0.0.1:9099";
process.env.PROFILE_UPLOAD_DIRECTORY = await mkdtemp(path.join(os.tmpdir(), "skillconnect-profile-images-"));
const uploadDirectory = process.env.PROFILE_UPLOAD_DIRECTORY;
const [{ serverApp }, { getFirestore }, { getAuth }] = await Promise.all([
  import("../index.js"),
  import("firebase-admin/firestore"),
  import("firebase-admin/auth")
]);
const database = getFirestore();
const auth = getAuth();
const authEmulator = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;

after(async () => {
  await rm(uploadDirectory, { recursive: true, force: true });
});

async function createEmulatorUser() {
  const response = await fetch(`${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: `profile-${randomUUID()}@skillconnect.test`,
      password: "Test-password-123",
      returnSecureToken: true
    })
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("customer and provider profile photo APIs enforce roles and privately return each user's image", async t => {
  const server = serverApp.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const customer = await createEmulatorUser();
  const otherUser = await createEmulatorUser();
  const customerRef = database.doc(`users/${customer.localId}`);
  const otherUserRef = database.doc(`users/${otherUser.localId}`);
  await Promise.all([
    customerRef.set({ role: "Customer" }),
    otherUserRef.set({ role: "Service Provider" })
  ]);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const image = Buffer.from([0xff, 0xd8, 0xff, 0x01, 0x02]);

  try {
    const unauthenticated = await fetch(`${baseUrl}/api/customer/profile-image`);
    assert.equal(unauthenticated.status, 401);

    const upload = await fetch(`${baseUrl}/api/customer/profile-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${customer.idToken}`, "Content-Type": "image/jpeg" },
      body: image
    });
    assert.equal(upload.status, 200);
    assert.deepEqual(await upload.json(), { contentType: "image/jpeg" });

    const download = await fetch(`${baseUrl}/api/customer/profile-image`, {
      headers: { Authorization: `Bearer ${customer.idToken}` }
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "image/jpeg");
    assert.equal(download.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), image);

    const providerUpload = await fetch(`${baseUrl}/api/customer/profile-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${otherUser.idToken}`, "Content-Type": "image/jpeg" },
      body: image
    });
    assert.equal(providerUpload.status, 403);

    const providerRouteUpload = await fetch(`${baseUrl}/api/provider/profile-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${otherUser.idToken}`, "Content-Type": "image/jpeg" },
      body: image
    });
    assert.equal(providerRouteUpload.status, 200);
    assert.deepEqual(await providerRouteUpload.json(), { contentType: "image/jpeg" });

    const providerDownload = await fetch(`${baseUrl}/api/provider/profile-image`, {
      headers: { Authorization: `Bearer ${otherUser.idToken}` }
    });
    assert.equal(providerDownload.status, 200);
    assert.equal(providerDownload.headers.get("content-type"), "image/jpeg");
    assert.equal(providerDownload.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await providerDownload.arrayBuffer()), image);

    const customerOnProviderRoute = await fetch(`${baseUrl}/api/provider/profile-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${customer.idToken}`, "Content-Type": "image/jpeg" },
      body: image
    });
    assert.equal(customerOnProviderRoute.status, 403);
  } finally {
    await Promise.all([
      customerRef.delete(),
      otherUserRef.delete(),
      auth.deleteUser(customer.localId),
      auth.deleteUser(otherUser.localId)
    ]);
  }
});
