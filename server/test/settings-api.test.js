import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

process.env.NODE_ENV = "test";
process.env.GCLOUD_PROJECT = "demo-skillconnect-server-test";
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= "127.0.0.1:9099";

const [{ serverApp }, { getFirestore }] = await Promise.all([
  import("../index.js"),
  import("firebase-admin/firestore")
]);
const db = getFirestore();

async function createAccount(role) {
  const suffix = randomUUID().replace(/-/g, "");
  const response = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${role.toLowerCase()}-${suffix}@example.test`,
        password: "A-test-password-123!"
      })
    }
  );
  const account = await response.json();
  assert.equal(response.ok, true, JSON.stringify(account));
  await db.doc(`users/${account.localId}`).set({
    uid: account.localId,
    role,
    name: role
  });
  return { uid: account.localId, token: account.idToken };
}

async function request(baseUrl, account, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${account.token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  return { response, body: await response.json() };
}

let server;
let baseUrl;
after(async () => {
  if (server) await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
});

test("settings APIs authorize admins, persist audited changes, and review deletions safely", async () => {
  const customer = await createAccount("Customer");
  const admin = await createAccount("Administrator");
  server = serverApp.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const forbidden = await request(baseUrl, customer, "/api/admin/settings");
  assert.equal(forbidden.response.status, 403);
  const settings = await request(baseUrl, admin, "/api/admin/settings");
  assert.equal(settings.response.status, 200);
  assert.equal(settings.body.general.websiteName, "SkillConnect");

  const savedGeneral = await request(baseUrl, admin, "/api/admin/settings/general", {
    method: "PUT",
    body: JSON.stringify({
      websiteName: "SkillConnect",
      websiteDescription: "Connect with trusted local professionals.",
      supportEmail: "support@example.test",
      supportPhone: ""
    })
  });
  assert.equal(savedGeneral.response.status, 200);
  assert.equal(savedGeneral.body.general.websiteDescription, "Connect with trusted local professionals.");

  const commission = await request(baseUrl, admin, "/api/admin/settings/commission", {
    method: "PUT",
    body: JSON.stringify({
      defaultPercentage: 9.5,
      active: true,
      effectiveAt: new Date().toISOString()
    })
  });
  assert.equal(commission.response.status, 200);
  assert.equal(commission.body.commission.current.defaultPercentage, 9.5);

  const announcement = await request(baseUrl, admin, "/api/admin/announcements", {
    method: "POST",
    body: JSON.stringify({
      title: "Service update",
      message: "Scheduled maintenance is complete.",
      visible: true,
      startsAt: null,
      endsAt: null
    })
  });
  assert.equal(announcement.response.status, 200);
  assert.equal(announcement.body.announcement.title, "Service update");

  const deletion = await request(baseUrl, customer, "/api/account-deletion-requests", {
    method: "POST",
    body: JSON.stringify({ reason: "I no longer need this account." })
  });
  assert.equal(deletion.response.status, 200);
  assert.equal(deletion.body.request.status, "PENDING");
  const reviewed = await request(
    baseUrl,
    admin,
    `/api/admin/account-deletion-requests/${customer.uid}`,
    {
      method: "PATCH",
      body: JSON.stringify({ status: "APPROVED" })
    }
  );
  assert.equal(reviewed.response.status, 200);
  assert.equal(reviewed.body.request.status, "APPROVED");
  assert.equal((await db.doc(`users/${customer.uid}`).get()).exists, true);
  assert.equal((await db.collection("adminAuditLogs").where("adminId", "==", admin.uid).get()).size, 4);
  assert.equal((await db.collection("notifications")
    .where("userId", "==", customer.uid).get()).size, 1);
});
