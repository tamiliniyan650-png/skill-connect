import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MIN_PROVIDER_PAYOUT_AMOUNT,
  requestProviderPayout,
  updateProviderPayout
} from "../provider-payouts.js";

class TestApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class Snapshot {
  constructor(ref, data) {
    this.ref = ref;
    this.id = ref.id;
    this.exists = data !== undefined;
    this.value = data;
  }

  data() {
    return this.value;
  }
}

class DocumentReference {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split("/").pop();
  }

  get() {
    return Promise.resolve(new Snapshot(this, this.db.documents.get(this.path)));
  }
}

class Query {
  constructor(db, collectionName, filters = [], max = Infinity) {
    this.db = db;
    this.collectionName = collectionName;
    this.filters = filters;
    this.max = max;
  }

  where(field, operator, value) {
    assert.equal(operator, "==");
    return new Query(this.db, this.collectionName, [...this.filters, [field, value]], this.max);
  }

  limit(max) {
    return new Query(this.db, this.collectionName, this.filters, max);
  }
}

class MemoryFirestore {
  constructor() {
    this.documents = new Map();
  }

  doc(path) {
    return new DocumentReference(this, path);
  }

  collection(name) {
    return new Query(this, name);
  }

  async runTransaction(callback) {
    const writes = [];
    const transaction = {
      get: async value => {
        if (value instanceof Query) {
          const prefix = `${value.collectionName}/`;
          const docs = [...this.documents.entries()]
            .filter(([path, data]) => path.startsWith(prefix)
              && value.filters.every(([field, expected]) => data[field] === expected))
            .slice(0, value.max)
            .map(([path, data]) => new Snapshot(this.doc(path), data));
          return { docs, size: docs.length, empty: docs.length === 0 };
        }
        return new Snapshot(value, this.documents.get(value.path));
      },
      create: (ref, data) => writes.push({ kind: "create", ref, data }),
      set: (ref, data) => writes.push({ kind: "set", ref, data }),
      update: (ref, data) => writes.push({ kind: "update", ref, data })
    };
    const result = await callback(transaction);
    for (const write of writes) {
      if (write.kind === "create" && this.documents.has(write.ref.path)) {
        throw new Error("Document already exists");
      }
      if (write.kind === "update" && !this.documents.has(write.ref.path)) {
        throw new Error("Document does not exist");
      }
    }
    for (const write of writes) {
      if (write.kind === "update") {
        this.documents.set(write.ref.path, { ...this.documents.get(write.ref.path), ...write.data });
      } else {
        this.documents.set(write.ref.path, write.data);
      }
    }
    return result;
  }

  seed(path, data) {
    this.documents.set(path, data);
  }
}

const fieldValue = { serverTimestamp: () => new Date("2026-04-02T00:00:00.000Z") };
const provider = { name: "Test Provider", business: "Test Services" };
const payoutSettings = {
  providerId: "provider-1",
  paymentMethod: "UPI",
  upiId: "provider@bank"
};
const earnedCommission = (providerId, providerEarnings) => ({
  providerId,
  providerEarnings,
  commissionStatus: "EARNED",
  status: "EARNED",
  paymentStatus: "PAID"
});

function serviceArgs(db, userId = "provider-1", requestId = "request-00000001") {
  return {
    db,
    FieldValue: fieldValue,
    ApiError: TestApiError,
    userId,
    provider,
    requestId
  };
}

test("provider can request the complete available balance after meeting the ₹500 minimum", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  db.seed("commissions/COM-one", earnedCommission("provider-1", 275.25));
  db.seed("commissions/COM-two", earnedCommission("provider-1", 224.75));

  const result = await requestProviderPayout(serviceArgs(db));

  assert.equal(MIN_PROVIDER_PAYOUT_AMOUNT, 500);
  assert.equal(result.amount, 500);
  assert.equal(result.status, "REQUESTED");
  assert.equal(db.documents.get("payouts/request-00000001").commissionIds.length, 2);
  assert.deepEqual(db.documents.get("payouts/request-00000001").paymentDetails, {
    upiId: "provider@bank"
  });
  const retry = await requestProviderPayout(serviceArgs(db));
  assert.equal(retry.reused, true);
});

test("provider cannot request below the minimum or reserve earnings twice", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  db.seed("commissions/COM-one", earnedCommission("provider-1", 499.99));
  await assert.rejects(requestProviderPayout(serviceArgs(db)), {
    code: "failed-precondition",
    message: /minimum withdrawal is/
  });
  assert.equal(db.documents.has("payouts/request-00000001"), false);

  db.seed("commissions/COM-one", earnedCommission("provider-1", 500));
  await requestProviderPayout(serviceArgs(db));
  await assert.rejects(requestProviderPayout(serviceArgs(db, "provider-1", "request-00000002")), {
    code: "failed-precondition"
  });
});

test("admin payout lifecycle requires processing and records unique settlement details atomically", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  db.seed("commissions/COM-one", earnedCommission("provider-1", 500));
  const request = await requestProviderPayout(serviceArgs(db));
  const actionArgs = {
    db,
    FieldValue: fieldValue,
    ApiError: TestApiError,
    payoutId: request.id,
    adminId: "admin-1"
  };
  await assert.rejects(updateProviderPayout({
    ...actionArgs, action: "PAID", amount: 500, paymentMethod: "UPI",
    transactionReference: "UTR-123456", payoutDate: "2026-04-02"
  }), { code: "failed-precondition" });
  await updateProviderPayout({ ...actionArgs, action: "APPROVED" });
  await updateProviderPayout({ ...actionArgs, action: "PROCESSING" });
  await assert.rejects(updateProviderPayout({
    ...actionArgs, action: "PAID", amount: 499, paymentMethod: "UPI",
    transactionReference: "UTR-123456", payoutDate: "2026-04-02"
  }), { code: "failed-precondition" });
  const paid = await updateProviderPayout({
    ...actionArgs, action: "PAID", amount: 500, paymentMethod: "UPI",
    transactionReference: "UTR-123456", payoutDate: "2026-04-02"
  });

  assert.equal(paid.status, "PAID");
  assert.equal(db.documents.get("payouts/request-00000001").adminId, "admin-1");
  assert.equal(db.documents.get("payouts/request-00000001").transactionReference, "UTR-123456");
  assert.equal(db.documents.get("payouts/request-00000001").paymentMethod, "UPI");
  assert.equal(db.documents.get("payouts/request-00000001").payoutDate, "2026-04-02");
  assert.equal(db.documents.get("commissions/COM-one").commissionStatus, "PAID");
  assert.equal([...db.documents.keys()].filter(path =>
    path.startsWith("payoutTransactionReferences/")).length, 1);
  const retry = await updateProviderPayout({
    ...actionArgs, action: "PAID", amount: 500, paymentMethod: "UPI",
    transactionReference: " utr-123456 ", payoutDate: "2026-04-02"
  });
  assert.equal(retry.reused, true);
});

test("a transaction reference cannot be reused by another provider payout", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  db.seed("commissions/COM-one", earnedCommission("provider-1", 500));
  const first = await requestProviderPayout(serviceArgs(db));
  const action = { db, FieldValue: fieldValue, ApiError: TestApiError, adminId: "admin-1" };
  await updateProviderPayout({ ...action, payoutId: first.id, action: "APPROVED" });
  await updateProviderPayout({ ...action, payoutId: first.id, action: "PROCESSING" });
  await updateProviderPayout({
    ...action, payoutId: first.id, action: "PAID", amount: 500, paymentMethod: "UPI",
    transactionReference: "UTR-DUPLICATE", payoutDate: "2026-04-02"
  });

  db.seed("providerPayoutSettings/provider-2", { ...payoutSettings, providerId: "provider-2" });
  db.seed("commissions/COM-two", earnedCommission("provider-2", 500));
  const second = await requestProviderPayout(serviceArgs(db, "provider-2", "request-00000002"));
  await updateProviderPayout({ ...action, payoutId: second.id, action: "APPROVED" });
  await updateProviderPayout({ ...action, payoutId: second.id, action: "PROCESSING" });
  await assert.rejects(updateProviderPayout({
    ...action, payoutId: second.id, action: "PAID", amount: 500, paymentMethod: "UPI",
    transactionReference: " utr-duplicate ", payoutDate: "2026-04-02"
  }), { code: "already-exists" });
  assert.equal(db.documents.get(`payouts/${second.id}`).status, "PROCESSING");
});

test("admin payout actions write an audit record without payout destination details", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  db.seed("commissions/COM-one", earnedCommission("provider-1", 500));
  const payout = await requestProviderPayout(serviceArgs(db));
  await updateProviderPayout({
    db, FieldValue: fieldValue, ApiError: TestApiError,
    payoutId: payout.id, adminId: "admin-1", action: "APPROVED",
    auditRef: db.doc("adminAuditLogs/approve")
  });
  const paidAuditRef = db.doc("adminAuditLogs/paid");
  await updateProviderPayout({
    db, FieldValue: fieldValue, ApiError: TestApiError,
    payoutId: payout.id, adminId: "admin-1", action: "PROCESSING",
    auditRef: db.doc("adminAuditLogs/process")
  });
  await updateProviderPayout({
    db, FieldValue: fieldValue, ApiError: TestApiError,
    payoutId: payout.id, adminId: "admin-1", action: "PAID",
    amount: 500, paymentMethod: "UPI",
    transactionReference: "UTR-AUDIT-123", payoutDate: "2026-04-02",
    auditRef: paidAuditRef
  });

  assert.deepEqual(db.documents.get(paidAuditRef.path), {
    adminId: "admin-1",
    action: "provider_payout_paid",
    recordType: "payouts",
    recordId: payout.id,
    status: "SUCCESS",
    createdAt: fieldValue.serverTimestamp()
  });
  assert.equal("paymentDetails" in db.documents.get(paidAuditRef.path), false);
});

test("rejected requests release reserved commissions and invalid payout details are rejected", async () => {
  const db = new MemoryFirestore();
  db.seed("providerPayoutSettings/provider-1", {
    providerId: "provider-1",
    paymentMethod: "UPI",
    upiId: "invalid"
  });
  db.seed("commissions/COM-one", earnedCommission("provider-1", 500));
  await assert.rejects(requestProviderPayout(serviceArgs(db)), {
    code: "failed-precondition",
    message: /valid UPI/
  });

  db.seed("providerPayoutSettings/provider-1", payoutSettings);
  const payout = await requestProviderPayout(serviceArgs(db));
  await updateProviderPayout({
    db,
    FieldValue: fieldValue,
    ApiError: TestApiError,
    payoutId: payout.id,
    adminId: "admin-1",
    action: "REJECTED"
  });
  const replacement = await requestProviderPayout(serviceArgs(db, "provider-1", "request-00000002"));
  assert.equal(replacement.amount, 500);
});
