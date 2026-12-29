import assert from "node:assert/strict";
import { test } from "node:test";
import { processRazorpayBookingWebhook } from "../razorpay-webhook.js";
import {
  buildBookingCommission,
  buildCommissionRefundUpdate,
  isCommissionPayable,
  payableProviderEarnings
} from "../booking-commission.js";

class MockFirestore {
  documents = new Map();

  doc(path) {
    return {
      path,
      get: async () => this.snapshot(path),
      data: () => this.documents.get(path),
      id: path.slice(path.lastIndexOf("/") + 1)
    };
  }

  collection(name) {
    return {
      where: (field, _operator, value) => ({
        limit: () => ({
          get: async () => {
            const documents = [...this.documents.entries()]
              .filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value)
              .map(([path]) => ({ ref: this.doc(path), data: () => this.documents.get(path) }));
            return { empty: documents.length === 0, size: documents.length, docs: documents };
          }
        })
      })
    };
  }

  snapshot(path) {
    const data = this.documents.get(path);
    return {
      exists: data !== undefined,
      id: path.slice(path.lastIndexOf("/") + 1),
      data: () => data
    };
  }

  async runTransaction(callback) {
    const writes = [];
    const transaction = {
      get: async ref => this.snapshot(ref.path),
      create: (ref, data) => writes.push({ type: "create", path: ref.path, data }),
      update: (ref, data) => writes.push({ type: "update", path: ref.path, data })
    };
    const result = await callback(transaction);
    for (const write of writes) {
      if (write.type === "create") {
        assert.equal(this.documents.has(write.path), false);
        this.documents.set(write.path, write.data);
      } else {
        const current = this.documents.get(write.path);
        assert.ok(current);
        const updated = { ...current };
        for (const [key, value] of Object.entries(write.data)) {
          if (value === MockFirestore.DELETE) delete updated[key];
          else updated[key] = value;
        }
        this.documents.set(write.path, updated);
      }
    }
    return result;
  }

  static DELETE = Symbol("delete");
}

const fieldValue = {
  serverTimestamp: () => new Date("2026-01-01T00:00:00.000Z"),
  delete: () => MockFirestore.DELETE
};

function setupFirestore() {
  const db = new MockFirestore();
  db.documents.set("paymentOrders/BK123", {
    bookingId: "BK123",
    userId: "customer_1",
    orderId: "order_123",
    amountPaise: 25000,
    currency: "INR",
    status: "CREATED"
  });
  db.documents.set("bookings/BK123", {
    customerId: "customer_1",
    customerName: "Customer",
    providerId: "provider_1",
    providerName: "Provider",
    categoryId: "electrical",
    amount: 250,
    paymentMethod: "Online",
    paymentStatus: "PENDING",
    status: "PENDING"
  });
  db.documents.set("categories/electrical", {
    name: "Electrical Services",
    commission: 10,
    active: true
  });
  return db;
}

function eventBody(event, status, amount = 25000) {
  return {
    event,
    payload: {
      payment: {
        entity: {
          id: "pay_123",
          order_id: "order_123",
          amount,
          currency: "INR",
          status
        }
      }
    }
  };
}

test("records paid and captured events and acknowledges duplicate deliveries", async () => {
  const db = setupFirestore();
  const input = {
    db,
    FieldValue: fieldValue,
    body: eventBody("order.paid", "captured"),
    eventId: "evt_order_paid_123",
    rawBody: Buffer.from("order-paid")
  };

  assert.deepEqual(await processRazorpayBookingWebhook(input), { status: "processed" });
  assert.equal(db.documents.get("bookings/BK123").paymentStatus, "PAID");
  assert.equal(db.documents.get("transactions/BK123").razorpayPaymentId, "pay_123");
  assert.equal(db.documents.get("transactions/BK123").commissionAmount, 25);
  assert.equal(db.documents.get("transactions/BK123").providerEarnings, 225);
  assert.equal(db.documents.get("commissions/COMBK123").commissionPercentage, 10);
  assert.equal(db.documents.get("commissions/COMBK123").serviceCategory, "Electrical Services");
  assert.equal(db.documents.get("commissions/COMBK123").commissionStatus, "EARNED");
  assert.equal(db.documents.get("commissions/COMBK123").status, "EARNED");
  assert.equal(db.documents.get("paymentOrders/BK123").status, "VERIFIED");
  assert.equal(db.documents.get("notifications/PAYMENT_COMPLETED_pay_123_customer_1").userId, "customer_1");
  assert.equal(db.documents.get("notifications/PAYMENT_RECEIVED_pay_123_provider_1").userId, "provider_1");
  assert.deepEqual(await processRazorpayBookingWebhook(input), { status: "duplicate" });
  assert.deepEqual(await processRazorpayBookingWebhook({
    ...input,
    body: eventBody("payment.captured", "captured"),
    eventId: "evt_payment_captured_123",
    rawBody: Buffer.from("payment-captured")
  }), { status: "already-paid" });
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("transactions/")).length, 1);
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("commissions/")).length, 1);
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("notifications/")).length, 2);
});

test("uses the current category percentage and rounds commission to paise", async () => {
  const db = setupFirestore();
  db.documents.get("categories/electrical").commission = 12.5;
  const result = await processRazorpayBookingWebhook({
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.captured", "captured"),
    eventId: "evt_current_category_rate",
    rawBody: Buffer.from("current-category-rate")
  });

  assert.deepEqual(result, { status: "processed" });
  assert.equal(db.documents.get("commissions/COMBK123").commissionPercentage, 12.5);
  assert.equal(db.documents.get("commissions/COMBK123").commissionAmount, 31.25);
  assert.equal(db.documents.get("commissions/COMBK123").providerEarnings, 218.75);
});

test("webhook payment capture applies the active platform policy and notification preferences", async () => {
  const db = setupFirestore();
  db.documents.set("platformSettings/commission", {
    current: {
      defaultPercentage: 7.5,
      active: true,
      effectiveAt: "2025-01-01T00:00:00.000Z"
    }
  });
  db.documents.set("userSettings/customer_1", {
    notificationPreferences: { paymentNotifications: false }
  });
  db.documents.set("providerSettings/provider_1", {
    notificationPreferences: { paymentUpdates: false }
  });

  const result = await processRazorpayBookingWebhook({
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.captured", "captured"),
    eventId: "evt_platform_policy",
    rawBody: Buffer.from("platform-policy")
  });

  assert.deepEqual(result, { status: "processed" });
  assert.equal(db.documents.get("commissions/COMBK123").commissionPercentage, 7.5);
  assert.equal(db.documents.get("commissions/COMBK123").commissionAmount, 18.75);
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("notifications/")).length, 0);
});

test("rounds fractional paise and keeps commission plus earnings equal to payment", () => {
  const commission = buildBookingCommission({
    booking: {
      customerId: "customer_1",
      providerId: "provider_1"
    },
    category: { id: "category_1", name: "Carpentry", commission: 12.5 },
    bookingId: "BK_DECIMAL",
    paymentId: "pay_decimal",
    amountPaise: 10005,
    createdAt: new Date("2026-01-01T00:00:00.000Z")
  });

  assert.equal(commission.commissionAmount, 12.51);
  assert.equal(commission.providerEarnings, 87.54);
  assert.equal(Math.round((commission.commissionAmount + commission.providerEarnings) * 100), 10005);
});

test("records ₹150 commission as EARNED for a verified ₹1,500 payment", async () => {
  const db = setupFirestore();
  db.documents.get("paymentOrders/BK123").amountPaise = 150000;
  db.documents.get("bookings/BK123").amount = 1500;
  const result = await processRazorpayBookingWebhook({
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.captured", "captured", 150000),
    eventId: "evt_1500_paid",
    rawBody: Buffer.from("verified-1500")
  });

  assert.deepEqual(result, { status: "processed" });
  const commission = db.documents.get("commissions/COMBK123");
  assert.equal(commission.serviceAmount, 1500);
  assert.equal(commission.commissionAmount, 150);
  assert.equal(commission.providerEarnings, 1350);
  assert.equal(commission.commissionStatus, "EARNED");
  assert.equal(commission.status, "EARNED");
});

test("commission becomes REFUNDED with reversal and recovery after settlement", () => {
  const commission = {
    amount: 150,
    providerAmount: 1350,
    commissionAmount: 150,
    providerEarnings: 1350,
    commissionStatus: "PAID",
    status: "PAID"
  };
  const update = buildCommissionRefundUpdate(commission, {
    paymentStatus: "REFUNDED",
    refundAmountPaise: 150000,
    serviceAmountPaise: 150000,
    refundId: "refund_1500",
    updatedAt: new Date("2026-01-01T00:00:00.000Z")
  });

  assert.equal(update.commissionStatus, "REFUNDED");
  assert.equal(update.status, "REFUNDED");
  assert.equal(update.commissionReversalAmount, 150);
  assert.equal(update.providerEarningsReversal, 1350);
  assert.equal(update.providerRecoveryRequired, true);
  assert.equal(update.providerRecoveryAmount, 1350);
});

test("partial refunds reverse commission proportionally without marking it fully refunded", () => {
  const update = buildCommissionRefundUpdate({
    amount: 150,
    providerAmount: 1350,
    commissionAmount: 150,
    providerEarnings: 1350,
    commissionStatus: "PAID",
    status: "PAID"
  }, {
    paymentStatus: "PARTIALLY_REFUNDED",
    refundAmountPaise: 50000,
    serviceAmountPaise: 150000,
    refundId: "refund_partial",
    updatedAt: new Date("2026-01-01T00:00:00.000Z")
  });

  assert.equal(update.paymentStatus, "PARTIALLY_REFUNDED");
  assert.equal(update.commissionReversalAmount, 50);
  assert.equal(update.providerEarningsReversal, 450);
  assert.equal(update.commissionStatus, undefined);
  assert.equal(update.providerRecoveryRequired, true);
  assert.equal(update.providerRecoveryAmount, 450);
});

test("refund-pending and refunded commissions cannot be newly paid out", () => {
  const earned = {
    status: "EARNED",
    commissionStatus: "EARNED",
    paymentStatus: "PAID",
    providerEarnings: 1350
  };
  assert.equal(isCommissionPayable(earned), true);
  assert.equal(payableProviderEarnings(earned), 1350);
  assert.equal(isCommissionPayable({ ...earned, paymentStatus: "REFUND_PENDING" }), false);
  assert.equal(isCommissionPayable({ ...earned, commissionStatus: "REFUNDED" }), false);
  assert.equal(isCommissionPayable({ status: "PENDING" }), false);
  assert.equal(isCommissionPayable({ status: "PENDING", paymentStatus: "PAID" }), true);
  assert.equal(payableProviderEarnings({ ...earned, providerEarningsReversal: 1350 }), 0);
});

test("records failed payment attempts without blocking retries", async () => {
  const db = setupFirestore();
  const result = await processRazorpayBookingWebhook({
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.failed", "failed"),
    rawBody: Buffer.from("failed")
  });

  assert.deepEqual(result, { status: "failed" });
  assert.equal(db.documents.get("bookings/BK123").paymentStatus, "PENDING");
  assert.equal(db.documents.get("bookings/BK123").lastPaymentAttemptStatus, "FAILED");
  assert.equal(db.documents.get("paymentOrders/BK123").paymentStatus, "FAILED");
  assert.equal(db.documents.has("commissions/COMBK123"), false);
  assert.equal(db.documents.get("notifications/PAYMENT_UNSUCCESSFUL_pay_123_customer_1").type, "PAYMENT_FAILED");
  const repeatedFailure = await processRazorpayBookingWebhook({
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.failed", "failed"),
    eventId: "evt_failed_duplicate_delivery",
    rawBody: Buffer.from("failed-duplicate")
  });
  assert.deepEqual(repeatedFailure, { status: "failed" });
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("notifications/")).length, 1);
});

test("records commission atomically for a captured direct quotation payment", async () => {
  const db = setupFirestore();
  db.documents.delete("paymentOrders/BK123");
  db.documents.get("bookings/BK123").bookingType = "DIRECT";
  db.documents.get("bookings/BK123").status = "ACCEPTED";
  db.documents.get("bookings/BK123").acceptedQuotationId = "QUOTE123";
  db.documents.set("quotations/QUOTE123", {
    id: "QUOTE123",
    bookingId: "BK123",
    customerId: "customer_1",
    providerId: "provider_1",
    grandTotal: 250,
    status: "ACCEPTED",
    paymentMethod: "Online",
    paymentStatus: "UNPAID"
  });
  db.documents.set("quotationPaymentOrders/QUOTE123", {
    quotationId: "QUOTE123",
    bookingId: "BK123",
    userId: "customer_1",
    orderId: "order_123",
    amountPaise: 25000,
    currency: "INR",
    status: "CREATED"
  });
  const input = {
    db,
    FieldValue: fieldValue,
    body: eventBody("payment.captured", "captured"),
    eventId: "evt_quote_capture",
    rawBody: Buffer.from("quote-captured")
  };

  assert.deepEqual(await processRazorpayBookingWebhook(input), { status: "processed" });
  assert.equal(db.documents.get("bookings/BK123").paymentStatus, "PAID");
  assert.equal(db.documents.get("bookings/BK123").status, "CONFIRMED");
  assert.equal(db.documents.get("quotationPayments/QUOTE123").commissionAmount, 25);
  assert.equal(db.documents.get("commissions/COMBK123").providerEarnings, 225);
  assert.deepEqual(await processRazorpayBookingWebhook(input), { status: "duplicate" });
  assert.equal([...db.documents.keys()].filter(path => path.startsWith("commissions/")).length, 1);
});
