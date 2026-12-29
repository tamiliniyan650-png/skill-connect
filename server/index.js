import { createHash, createPrivateKey, randomUUID } from "node:crypto";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Razorpay from "razorpay";
import { loadFirebaseServiceAccount } from "./firebase-config.js";
import { signatureMatches } from "./payment-crypto.js";
import { errorText, razorpayOrderFailure } from "./payment-errors.js";
import { processRazorpayBookingWebhook } from "./razorpay-webhook.js";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import {
  customerProfileImageFileName,
  detectCustomerProfileImageType
} from "./customer-profile-images.js";
import {
  buildBookingCommission,
  buildCommissionRefundUpdate,
  resolveBookingCategoryRef
} from "./booking-commission.js";
import {
  notificationPreferenceEnabled,
  resolveEffectiveCommissionPolicy,
  stageCommissionPolicy,
  validateCommissionPolicy,
  validateGeneralSettings
} from "./settings-domain.js";
import {
  requestProviderPayout as createProviderPayoutRequest,
  updateProviderPayout as applyProviderPayoutAction
} from "./provider-payouts.js";
import { answerAdminQuestion } from "./chatbot.js";

const serverFile = fileURLToPath(import.meta.url);
const serverDirectory = path.dirname(serverFile);
const dotenvResult = dotenv.config({ path: path.join(serverDirectory, ".env") });
if (dotenvResult.error && dotenvResult.error.code !== "ENOENT") {
  console.error("Could not load the payment backend .env file:", dotenvResult.error.message);
}
const profileUploadDirectory = path.resolve(
  serverDirectory,
  process.env.PROFILE_UPLOAD_DIRECTORY || "profile-uploads"
);

function initializeFirebaseAdmin() {
  if (getApps().some(app => app.name === "[DEFAULT]")) return;

  if (process.env.NODE_ENV === "test"
    && process.env.FIRESTORE_EMULATOR_HOST
    && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    initializeApp({
      projectId: process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "demo-skillconnect-server-test"
    });
    return;
  }

  let stage = "configuration";
  try {
    const serviceAccount = loadFirebaseServiceAccount({
      serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH
    });
    if (serviceAccount) {
      stage = "private key";
      createPrivateKey(serviceAccount.private_key);
    }
    stage = "Firebase Admin";
    const firebaseAppOptions = serviceAccount
      ? { credential: cert(serviceAccount) }
      : { credential: applicationDefault() };
    initializeApp(firebaseAppOptions);
  } catch (error) {
    const safeConfigurationMessages = new Set([
      "FIREBASE_SERVICE_ACCOUNT_PATH does not point to a readable service account JSON file.",
      "FIREBASE_SERVICE_ACCOUNT_PATH points to an empty file.",
      "Firebase service account JSON must be valid and include type, project_id, private_key, and client_email."
    ]);
    let detail = "Firebase Admin rejected the configured credentials.";
    if (stage === "private key") {
      detail = "The service-account private_key is not a valid PEM private key.";
    } else if (stage === "configuration") {
      detail = error instanceof Error && safeConfigurationMessages.has(error.message)
        ? error.message
        : "Check FIREBASE_SERVICE_ACCOUNT_PATH and the service-account JSON file.";
    }
    console.error(`Firebase Admin initialization failed: ${detail}`);
    throw new Error("Firebase Admin initialization failed; server startup aborted.");
  }
}

initializeFirebaseAdmin();

const db = getFirestore();
function trustedNotification({
  userId, title, message, type, relatedId, relatedType, actorId, actionUrl, now,
  notificationId
}) {
  const id = notificationId || `${type}_${relatedId}_${actorId}_${userId}`
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 500);
  return {
    ref: db.doc(`notifications/${id}`),
    data: {
      userId,
      title: String(title).slice(0, 120),
      message: String(message).slice(0, 500),
      type,
      read: false,
      createdAt: now,
      updatedAt: now,
      relatedId: String(relatedId).slice(0, 128),
      relatedType,
      actorId,
      actionUrl
    }
  };
}
const api = express();
const PORT = Number(process.env.PORT || 3001);
const localOrigins = [
  "http://localhost:5000",
  "http://localhost:5500",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://127.0.0.1:5000",
  "http://127.0.0.1:5500",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001"
];
const productionOrigins = [
  "https://skill-connect-91b26.web.app",
  "https://skill-connect-91b26.firebaseapp.com"
];
const allowedOrigins = new Set([
  ...localOrigins,
  ...productionOrigins,
  ...(process.env.FRONTEND_ORIGINS || "")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean)
]);

class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = ({
      unauthenticated: 401,
      "invalid-argument": 400,
      "not-found": 404,
      "permission-denied": 403,
      "failed-precondition": 409,
      "already-exists": 409,
      aborted: 409,
      unavailable: 503
    })[code] || 500;
  }
}

api.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) callback(null, true);
    else {
      console.warn("Rejected payment API origin:", origin);
      callback(new ApiError("permission-denied", "This website is not allowed to use the payment API."));
    }
  }
}));
api.use(express.json({
  limit: "32kb",
  verify(request, _response, body) {
    request.rawBody = Buffer.from(body);
  }
}));

function requireUser(request) {
  if (!request.user?.uid) {
    throw new ApiError("unauthenticated", "Sign in before starting payment.");
  }
  return request.user.uid;
}

async function requireAdministrator(request) {
  const uid = requireUser(request);
  const profile = await db.doc(`users/${uid}`).get();
  const role = String(profile.data()?.role || "").trim().toLowerCase();
  if (!profile.exists || !["admin", "administrator"].includes(role)) {
    throw new ApiError("permission-denied", "Only an authorized administrator can manage platform settings.");
  }
  return uid;
}

function requireBookingId(value) {
  if (typeof value !== "string" || !/^BK[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new ApiError("invalid-argument", "A valid booking ID is required.");
  }
  return value;
}

function requireQuotationId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new ApiError("invalid-argument", "A valid quotation ID is required.");
  }
  return value;
}

function requireModuleId(value, label, minLength = 1) {
  if (typeof value !== "string" || value.length < minLength
    || value.length > 80 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ApiError("invalid-argument", `A valid ${label} is required.`);
  }
  return value;
}

async function requireVerifiedProvider(userId) {
  const [userSnapshot, providerSnapshot] = await Promise.all([
    db.doc(`users/${userId}`).get(),
    db.doc(`providers/${userId}`).get()
  ]);
  if (String(userSnapshot.data()?.role || "").trim() !== "Service Provider") {
    throw new ApiError("permission-denied", "Only providers can manage provider purchases.");
  }
  const provider = providerSnapshot.data();
  if (!providerSnapshot.exists || provider.approvalStatus !== "approved"
    || provider.verificationStatus !== "verified") {
    throw new ApiError("failed-precondition", "A verified provider account is required.");
  }
  return provider;
}

function validPrice(amount) {
  const paise = Math.round(Number(amount) * 100);
  if (!Number.isSafeInteger(paise) || paise < 100 || paise > 1000000000) {
    throw new ApiError("failed-precondition", "The configured price is invalid.");
  }
  return paise;
}

export async function createFeaturedRequest(request) {
  const userId = requireUser(request);
  const packageId = requireModuleId(request.body?.packageId, "featured package ID");
  const requestId = `FL_${createHash("sha256").update(`${userId}:${packageId}`).digest("hex")}`;
  const userRef = db.doc(`users/${userId}`);
  const providerRef = db.doc(`providers/${userId}`);
  const packageRef = db.doc(`featuredPackages/${packageId}`);
  const requestRef = db.doc(`featuredRequests/${requestId}`);
  const listingRef = db.doc(`featuredListings/${userId}`);

  await db.runTransaction(async transaction => {
    const [userSnapshot, providerSnapshot, packageSnapshot, requestSnapshot, listingSnapshot] =
      await Promise.all([
        transaction.get(userRef),
        transaction.get(providerRef),
        transaction.get(packageRef),
        transaction.get(requestRef),
        transaction.get(listingRef)
      ]);
    const provider = providerSnapshot.data();
    if (userSnapshot.data()?.role !== "Service Provider"
      || !providerSnapshot.exists
      || provider.approvalStatus !== "approved"
      || provider.verificationStatus !== "verified") {
      throw new ApiError("failed-precondition", "A verified provider account is required to request a featured listing.");
    }
    if (!packageSnapshot.exists || packageSnapshot.data().active !== true) {
      throw new ApiError("failed-precondition", "This featured package is no longer available.");
    }

    const featuredPackage = packageSnapshot.data();
    const price = Number(featuredPackage.price);
    const durationDays = Number(featuredPackage.durationDays);
    validPrice(price);
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      throw new ApiError("failed-precondition", "The featured package has an invalid duration.");
    }
    const now = Timestamp.now();
    const existing = requestSnapshot.data();
    const existingIsActive = existing?.status === "ACTIVE"
      && existing.expiresAt?.toMillis?.() > now.toMillis();
    if (existing && (["PENDING", "APPROVED", "PAYMENT_PENDING"].includes(existing.status)
      || existingIsActive)) {
      throw new ApiError("already-exists", "You already have an active or pending request for this package.");
    }
    const activeListing = listingSnapshot.data();
    if (listingSnapshot.exists && activeListing.status === "ACTIVE"
      && activeListing.expiresAt?.toMillis?.() > now.toMillis()) {
      throw new ApiError("already-exists", "You already have an active featured listing.");
    }

    const providerName = String(provider.business || provider.name || userSnapshot.data()?.name || "").trim();
    if (!providerName) {
      throw new ApiError("failed-precondition", "Add a provider or business name before requesting a featured listing.");
    }
    transaction.set(requestRef, {
      providerId: userId,
      providerName,
      packageId,
      packageName: String(featuredPackage.name || packageId),
      price,
      durationDays,
      status: "PENDING",
      approvalStatus: "PENDING",
      paymentStatus: "UNPAID",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  });

  return { requestId, status: "PENDING" };
}

export async function activateFreeSubscription(request) {
  const userId = requireUser(request);
  await requireVerifiedProvider(userId);
  const planId = String(request.body?.planId || "").trim().toUpperCase();
  const planSnapshot = await db.doc(`subscriptionPlans/${planId}`).get();
  if (!planSnapshot.exists || planSnapshot.data().active !== true
    || Number(planSnapshot.data().price) !== 0
    || !Number.isInteger(Number(planSnapshot.data().durationDays))
    || Number(planSnapshot.data().durationDays) < 1) {
    throw new ApiError("failed-precondition", "This free subscription plan is unavailable.");
  }
  const subscriptionId = `SUB_${randomUUID()}`;
  const subscriptionRef = db.doc(`subscriptions/${subscriptionId}`);
  const activeSubscriptions = db.collection("subscriptions").where("userId", "==", userId);
  await db.runTransaction(async transaction => {
    const activeSnapshot = await transaction.get(activeSubscriptions);
    const now = Timestamp.now();
    const expiresAt = Timestamp.fromMillis(now.toMillis()
      + Number(planSnapshot.data().durationDays) * 24 * 60 * 60 * 1000);
    activeSnapshot.docs.filter(item => item.data().status === "ACTIVE"
      && item.data().expiresAt?.toMillis?.() > now.toMillis())
      .forEach(item => transaction.update(item.ref, {
        status: "SUPERSEDED",
        updatedAt: FieldValue.serverTimestamp()
      }));
    transaction.create(subscriptionRef, {
      userId,
      planId,
      planName: planSnapshot.data().name,
      amount: 0,
      paymentMethod: "FREE",
      status: "ACTIVE",
      startAt: now,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { subscriptionId, status: "ACTIVE" };
}

export async function createModulePaymentOrder(request) {
  const userId = requireUser(request);
  const provider = await requireVerifiedProvider(userId);
  const type = String(request.body?.type || "");
  const resourceId = requireModuleId(request.body?.resourceId, "subscription plan or featured request");
  const purchaseId = requireModuleId(request.body?.purchaseId, "purchase ID", 16);
  if (!["SUBSCRIPTION", "FEATURED"].includes(type)) {
    throw new ApiError("invalid-argument", "Choose a supported purchase type.");
  }
  const { client, keyId } = getRazorpay();
  const orderRef = db.doc(`modulePaymentOrders/${purchaseId}`);
  const featureRequestRef = type === "FEATURED" ? db.doc(`featuredRequests/${resourceId}`) : null;
  const listingRef = type === "FEATURED" ? db.doc(`featuredListings/${userId}`) : null;
  const planRef = type === "SUBSCRIPTION" ? db.doc(`subscriptionPlans/${resourceId}`) : null;
  const purchase = await db.runTransaction(async transaction => {
    const orderSnapshot = await transaction.get(orderRef);
    if (orderSnapshot.exists) {
      const current = orderSnapshot.data();
      if (current.userId !== userId || current.type !== type || current.resourceId !== resourceId) {
        throw new ApiError("failed-precondition", "This purchase ID is already in use.");
      }
      if (current.status === "CREATED" && current.orderId) {
        if (type === "FEATURED") {
          const [requestSnapshot, listingSnapshot] = await Promise.all([
            transaction.get(featureRequestRef),
            transaction.get(listingRef)
          ]);
          const listing = listingSnapshot.data();
          if (!requestSnapshot.exists
            || requestSnapshot.data().providerId !== userId
            || requestSnapshot.data().purchaseId !== purchaseId
            || requestSnapshot.data().status !== "PAYMENT_PENDING"
            || (listingSnapshot.exists && listing.status === "ACTIVE"
              && listing.expiresAt?.toMillis?.() > Date.now())
            || (listingSnapshot.exists && listing.status === "PAYMENT_PENDING"
              && listing.purchaseId !== purchaseId)) {
            throw new ApiError("failed-precondition", "This featured payment is no longer available.");
          }
          transaction.set(listingRef, {
            providerId: userId,
            requestId: resourceId,
            packageName: requestSnapshot.data().packageName,
            amount: Number(requestSnapshot.data().price),
            purchaseId,
            status: "PAYMENT_PENDING",
            updatedAt: FieldValue.serverTimestamp()
          });
        }
        return { reuse: true, orderId: current.orderId, amountPaise: current.amountPaise };
      }
      if (current.status === "CREATING"
        && Date.now() - (current.createdAt?.toMillis?.() || Date.now()) < 3 * 60 * 1000) {
        throw new ApiError("aborted", "A payment order is already being created. Please wait.");
      }
      if (["VERIFYING", "VERIFIED"].includes(current.status)) {
        throw new ApiError("failed-precondition", "This purchase is already being paid or has been paid.");
      }
    }

    const resourceSnapshot = type === "FEATURED"
      ? await transaction.get(featureRequestRef)
      : await transaction.get(planRef);
    let amount;
    let label;
    let durationDays;
    if (!resourceSnapshot.exists) {
      throw new ApiError("not-found", "The selected plan or featured request is unavailable.");
    }
    const resource = resourceSnapshot.data();
    if (type === "SUBSCRIPTION") {
      if (resource.active !== true || Number(resource.price) <= 0) {
        throw new ApiError("failed-precondition", "This paid subscription plan is unavailable.");
      }
      amount = Number(resource.price);
      label = String(resource.name || resourceId);
      durationDays = Number(resource.durationDays);
    } else {
      const approvedRequest = resource.status === "APPROVED"
        || (resource.status === "PAYMENT_PENDING" && resource.purchaseId === purchaseId);
      if (resource.providerId !== userId || !approvedRequest
        || resource.approvalStatus !== "APPROVED"
        || !Number.isFinite(Number(resource.price)) || Number(resource.price) <= 0) {
        throw new ApiError("failed-precondition", "This featured request is not approved for payment.");
      }
      const listingSnapshot = await transaction.get(listingRef);
      const listing = listingSnapshot.data();
      if (listingSnapshot.exists && listing.status === "ACTIVE"
        && listing.expiresAt?.toMillis?.() > Date.now()) {
        throw new ApiError("failed-precondition", "A featured listing is already active for this provider.");
      }
      if (listingSnapshot.exists && listing.status === "PAYMENT_PENDING"
        && listing.purchaseId !== purchaseId) {
        throw new ApiError("failed-precondition", "Another featured listing payment is already in progress.");
      }
      amount = Number(resource.price);
      label = String(resource.packageName || resourceId);
      durationDays = Number(resource.durationDays);
      transaction.set(listingRef, {
        providerId: userId,
        requestId: resourceId,
        packageName: label,
        amount,
        purchaseId,
        status: "PAYMENT_PENDING",
        updatedAt: FieldValue.serverTimestamp()
      });
      transaction.update(featureRequestRef, {
        status: "PAYMENT_PENDING",
        approvalStatus: "APPROVED",
        paymentStatus: "PENDING",
        purchaseId,
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      throw new ApiError("failed-precondition", "The configured plan duration is invalid.");
    }
    const amountPaise = validPrice(amount);
    const requestId = randomUUID();
    const orderData = {
      userId,
      providerName: String(provider.business || provider.name || ""),
      type,
      resourceId,
      label,
      durationDays,
      amount,
      amountPaise,
      currency: "INR",
      status: "CREATING",
      requestId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };
    if (orderSnapshot.exists) transaction.set(orderRef, orderData);
    else transaction.create(orderRef, orderData);
    return { reuse: false, amountPaise, requestId };
  });

  if (purchase.reuse) {
    return {
      keyId,
      orderId: purchase.orderId,
      amount: purchase.amountPaise,
      currency: "INR",
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  }
  try {
    const order = await client.orders.create({
      amount: purchase.amountPaise,
      currency: "INR",
      receipt: `SC${purchaseId.slice(0, 38)}`,
      notes: { purchaseId, type, resourceId, userId }
    });
    await db.runTransaction(async transaction => {
      const current = await transaction.get(orderRef);
      if (!current.exists || current.data().requestId !== purchase.requestId
        || current.data().status !== "CREATING") {
        throw new ApiError("aborted", "The payment order changed while it was being created.");
      }
      transaction.update(orderRef, {
        orderId: order.id,
        status: "CREATED",
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    return {
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  } catch (error) {
    await db.runTransaction(async transaction => {
      const [current, featureRequest, listing] = await Promise.all([
        transaction.get(orderRef),
        featureRequestRef ? transaction.get(featureRequestRef) : Promise.resolve(null),
        listingRef ? transaction.get(listingRef) : Promise.resolve(null)
      ]);
      if (current.exists && current.data().requestId === purchase.requestId) {
        transaction.delete(orderRef);
      }
      if (featureRequest?.exists && featureRequest.data().purchaseId === purchaseId
        && featureRequest.data().status === "PAYMENT_PENDING") {
        transaction.update(featureRequestRef, {
          status: "APPROVED",
          approvalStatus: "APPROVED",
          paymentStatus: "UNPAID",
          purchaseId: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp()
        });
      }
      if (listing?.exists && listing.data().status === "PAYMENT_PENDING"
        && listing.data().purchaseId === purchaseId) {
        transaction.delete(listingRef);
      }
    });
    if (error instanceof ApiError) throw error;
    console.error("Razorpay module order creation failed:", {
      purchaseId, type, error: errorText(error)
    });
    throw new ApiError("unavailable", "Razorpay could not create this payment order. Please try again.");
  }
}

export async function verifyModulePayment(request) {
  const userId = requireUser(request);
  await requireVerifiedProvider(userId);
  const purchaseId = requireModuleId(request.body?.purchaseId, "purchase ID", 16);
  const orderId = request.body?.razorpay_order_id;
  const paymentId = request.body?.razorpay_payment_id;
  const signature = request.body?.razorpay_signature;
  if (typeof orderId !== "string" || typeof paymentId !== "string"
    || orderId.length > 100 || paymentId.length > 100
    || !signatureMatches(process.env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`, signature)) {
    throw new ApiError("permission-denied", "Razorpay payment signature verification failed.");
  }
  const orderRef = db.doc(`modulePaymentOrders/${purchaseId}`);
  const transactionRef = db.doc(`transactions/MOD_${purchaseId}`);
  const claim = await db.runTransaction(async transaction => {
    const [orderSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(transactionRef)
    ]);
    if (!orderSnapshot.exists) throw new ApiError("not-found", "This payment order was not found.");
    const order = orderSnapshot.data();
    if (order.userId !== userId || order.orderId !== orderId) {
      throw new ApiError("permission-denied", "This payment order does not belong to your account.");
    }
    if (paymentSnapshot.exists && paymentSnapshot.data().status === "PAID"
      && paymentSnapshot.data().razorpayPaymentId === paymentId) {
      return { alreadyPaid: true, amountPaise: order.amountPaise };
    }
    if (order.status === "VERIFYING") {
      throw new ApiError("aborted", "Payment verification is already in progress. Please wait.");
    }
    if (order.status !== "CREATED") {
      throw new ApiError("failed-precondition", "This payment order is not awaiting verification.");
    }
    transaction.update(orderRef, {
      status: "VERIFYING",
      verificationPaymentId: paymentId,
      updatedAt: FieldValue.serverTimestamp()
    });
    return { alreadyPaid: false, amountPaise: order.amountPaise, order };
  });
  if (claim.alreadyPaid) return { status: "PAID", purchaseId };

  const { client } = getRazorpay();
  let capturedPayment;
  try {
    let payment = await client.payments.fetch(paymentId);
    if (payment.order_id !== orderId || payment.amount !== claim.amountPaise
      || payment.currency !== "INR") {
      throw new ApiError("failed-precondition", "The Razorpay payment does not match this order.");
    }
    if (payment.status === "authorized") {
      payment = await client.payments.capture(paymentId, claim.amountPaise, "INR");
    }
    if (payment.status !== "captured") {
      throw new ApiError("failed-precondition", "Razorpay has not captured this payment.");
    }
    capturedPayment = payment;
  } catch (error) {
    if (error instanceof ApiError || error?.statusCode) {
      await orderRef.update({
        status: "CREATED",
        verificationPaymentId: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay module payment verification failed:", {
      purchaseId, paymentId, error: errorText(error)
    });
    throw new ApiError("unavailable", "Razorpay could not confirm this payment. Retry verification from the provider page.");
  }

  const order = claim.order;
  const subscriptionRef = db.doc(`subscriptions/SUB_${purchaseId}`);
  const featureRequestRef = order.type === "FEATURED"
    ? db.doc(`featuredRequests/${order.resourceId}`) : null;
  const listingRef = order.type === "FEATURED"
    ? db.doc(`featuredListings/${userId}`) : null;
  const activeSubscriptionsQuery = order.type === "SUBSCRIPTION"
    ? db.collection("subscriptions").where("userId", "==", userId) : null;
  await db.runTransaction(async transaction => {
    const reads = [
      transaction.get(orderRef),
      transaction.get(transactionRef),
      ...(order.type === "SUBSCRIPTION"
        ? [transaction.get(subscriptionRef), transaction.get(activeSubscriptionsQuery)]
        : [transaction.get(featureRequestRef), transaction.get(listingRef)])
    ];
    const [orderSnapshot, paymentSnapshot, resourceSnapshot, relatedSnapshot] = await Promise.all(reads);
    if (!orderSnapshot.exists || orderSnapshot.data().status !== "VERIFYING"
      || orderSnapshot.data().verificationPaymentId !== paymentId) {
      throw new ApiError("aborted", "The payment order changed before verification completed.");
    }
    if (paymentSnapshot.exists && paymentSnapshot.data().status === "PAID") return;
    const now = Timestamp.now();
    const expiresAt = Timestamp.fromMillis(now.toMillis() + order.durationDays * 86400000);
    if (capturedPayment.amount !== order.amountPaise) {
      throw new ApiError("failed-precondition", "The captured payment amount does not match the order.");
    }
    if (order.type === "SUBSCRIPTION") {
      resourceSnapshot.docs
        .filter(item => item.data().status === "ACTIVE" && item.id !== subscriptionRef.id)
        .forEach(item => transaction.update(item.ref, {
          status: "SUPERSEDED",
          updatedAt: FieldValue.serverTimestamp()
        }));
      transaction.create(subscriptionRef, {
        userId,
        planId: order.resourceId,
        planName: order.label,
        amount: order.amount,
        paymentMethod: "Online",
        paymentId,
        purchaseId,
        status: "ACTIVE",
        startAt: now,
        expiresAt,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    } else {
      const featureRequest = resourceSnapshot;
      const listing = relatedSnapshot;
      if (!featureRequest.exists || featureRequest.data().providerId !== userId
        || featureRequest.data().status !== "PAYMENT_PENDING"
        || featureRequest.data().approvalStatus !== "APPROVED"
        || featureRequest.data().paymentStatus !== "PENDING"
        || featureRequest.data().purchaseId !== purchaseId
        || !listing.exists
        || listing.data().status !== "PAYMENT_PENDING"
        || listing.data().purchaseId !== purchaseId) {
        throw new ApiError("failed-precondition", "The featured request is no longer available for activation.");
      }
      transaction.set(listingRef, {
        providerId: userId,
        providerName: order.providerName,
        requestId: order.resourceId,
        packageName: order.label,
        amount: order.amount,
        paymentStatus: "PAID",
        approvalStatus: "APPROVED",
        status: "ACTIVE",
        purchaseId,
        startAt: now,
        expiresAt,
        updatedAt: FieldValue.serverTimestamp()
      });
      transaction.update(featureRequestRef, {
        status: "ACTIVE",
        approvalStatus: "APPROVED",
        paymentStatus: "PAID",
        purchaseId,
        activatedAt: FieldValue.serverTimestamp(),
        expiresAt,
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    transaction.create(transactionRef, {
      type: order.type,
      resourceId: order.resourceId,
      userId,
      providerId: userId,
      amount: order.amount,
      currency: "INR",
      paymentMethod: "Online",
      gateway: "razorpay",
      status: "PAID",
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      history: [historyEntry("PAYMENT_VERIFIED", userId, paymentId)],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.update(orderRef, {
      status: "VERIFIED",
      verifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  });
  return { status: "PAID", purchaseId };
}

export async function requestProviderPayout(request) {
  const userId = requireUser(request);
  const provider = await requireVerifiedProvider(userId);
  const requestId = requireModuleId(request.body?.requestId, "payout request ID", 16);
  return createProviderPayoutRequest({
    db,
    FieldValue,
    ApiError,
    userId,
    provider,
    requestId
  });
}

export async function administerProviderPayout(request) {
  const adminId = requireUser(request);
  const profile = await db.doc(`users/${adminId}`).get();
  if (!profile.exists) {
    throw new ApiError(
      "permission-denied",
      "The payment API could not find your SkillConnect profile. Configure its Firebase service account for the same project as the admin portal."
    );
  }
  const role = String(profile.data()?.role || "").trim().toLowerCase();
  if (!["admin", "administrator"].includes(role)) {
    throw new ApiError(
      "permission-denied",
      "Only an administrator can manage provider payouts. Set users/{uid}.role to admin or administrator in the backend's Firebase project."
    );
  }
  const payoutId = requireModuleId(request.body?.payoutId, "payout ID");
  const result = await applyProviderPayoutAction({
    db,
    FieldValue,
    ApiError,
    payoutId,
    adminId,
    auditRef: db.doc(`adminAuditLogs/${randomUUID()}`),
    action: String(request.body?.action || ""),
    amount: request.body?.amount,
    paymentMethod: String(request.body?.paymentMethod || ""),
    transactionReference: request.body?.transactionReference,
    payoutDate: request.body?.payoutDate
  });
  if (!result.reused) {
    const payoutSnapshot = await db.doc(`payouts/${payoutId}`).get();
    const payout = payoutSnapshot.data();
    if (payout?.providerId && ["APPROVED", "REJECTED", "PROCESSING", "PAID"].includes(result.status)) {
      try {
        await createNotificationRecord({
          userId: payout.providerId,
          role: "Service Provider",
          title: `Payout ${String(result.status).toLowerCase()}`,
          message: `Your payout request ${payoutId} is now ${String(result.status).toLowerCase()}.`,
          type: `PAYOUT_${result.status}`,
          relatedId: payoutId,
          relatedType: "PAYOUT",
          actorId: adminId,
          actionUrl: "../provider/earnings.html"
        });
      } catch (error) {
        console.error("Payout state was saved, but its provider notification failed:", {
          payoutId,
          error: errorText(error)
        });
        return {
          ...result,
          notificationWarning: "Payout status was saved, but the provider could not be notified."
        };
      }
    }
  }
  return result;
}

async function createNotificationRecord({
  userId, role, title, message, type, relatedId, relatedType, actorId,
  actionUrl, notificationId, messageId
}) {
  const settingsCollection = role === "Customer" ? "userSettings"
    : role === "Service Provider" ? "providerSettings" : "";
  if (!settingsCollection) throw new ApiError("failed-precondition", "Notification recipient role is not supported.");
  const settingsRef = db.doc(`${settingsCollection}/${userId}`);
  const notification = trustedNotification({
    userId,
    title,
    message,
    type,
    relatedId,
    relatedType,
    actorId,
    actionUrl,
    notificationId,
    now: FieldValue.serverTimestamp()
  });
  if (messageId) notification.data.messageId = messageId;
  return db.runTransaction(async transaction => {
    const [recipientSnapshot, settingsSnapshot, existingSnapshot] = await Promise.all([
      transaction.get(db.doc(`users/${userId}`)),
      transaction.get(settingsRef),
      transaction.get(notification.ref)
    ]);
    if (!recipientSnapshot.exists || recipientSnapshot.data().role !== role) {
      throw new ApiError("failed-precondition", "Notification recipient account could not be verified.");
    }
    if (existingSnapshot.exists) return { created: false, duplicate: true };
    if (!notificationPreferenceEnabled(settingsSnapshot.data(), role, type)) {
      return { created: false, preferenceDisabled: true };
    }
    transaction.create(notification.ref, notification.data);
    return { created: true };
  });
}

async function createActivityNotification(request) {
  const actorId = requireUser(request);
  const type = String(request.body?.type || "");
  const resourceId = String(request.body?.resourceId || "");
  if (!/^[A-Z_]{1,48}$/.test(type) || !/^[A-Za-z0-9_-]{1,300}$/.test(resourceId)) {
    throw new ApiError("invalid-argument", "A valid notification event and resource ID are required.");
  }

  if (type.startsWith("BOOKING_")) {
    const bookingSnapshot = await db.doc(`bookings/${resourceId}`).get();
    if (!bookingSnapshot.exists) throw new ApiError("not-found", "The booking for this notification was not found.");
    const booking = bookingSnapshot.data();
    const status = type.slice("BOOKING_".length);
    const allowedTypes = new Set([
      "CREATED", "ACCEPTED", "REJECTED", "CANCELLED", "CONFIRMED",
      "IN_PROGRESS", "COMPLETED", "DISPUTED"
    ]);
    const actorIsCustomer = booking.customerId === actorId;
    const actorIsProvider = booking.providerId === actorId;
    const correctActor = type === "BOOKING_CREATED"
      ? actorIsCustomer && booking.status === "PENDING"
      : booking.status === status
        && ((actorIsProvider && ["ACCEPTED", "REJECTED", "CONFIRMED", "IN_PROGRESS", "COMPLETED"].includes(status))
          || (actorIsCustomer && ["CANCELLED", "CONFIRMED", "DISPUTED"].includes(status)));
    if (!allowedTypes.has(status) || !correctActor) {
      throw new ApiError("permission-denied", "Only the booking participant who made this update can notify the other participant.");
    }
    const recipientId = actorIsCustomer ? booking.providerId : booking.customerId;
    const recipientRole = actorIsCustomer ? "Service Provider" : "Customer";
    const statusLabel = status.toLowerCase().replaceAll("_", " ");
    const title = status === "CREATED" ? "New booking request"
      : status === "COMPLETED" ? "Work completed"
        : status === "ACCEPTED" ? "Booking accepted"
          : status === "REJECTED" ? "Booking rejected"
            : status === "CANCELLED" ? "Booking cancelled"
              : status === "CONFIRMED" ? "Booking confirmed"
                : "Booking status updated";
    const result = await createNotificationRecord({
      userId: recipientId,
      role: recipientRole,
      title,
      message: status === "CREATED"
        ? `${String(booking.customerName || "A customer").slice(0, 100)} requested a service visit on ${String(booking.date || "").slice(0, 24)}.`
        : `Booking ${resourceId} is now ${statusLabel}.`,
      type,
      relatedId: resourceId,
      relatedType: "BOOKING",
      actorId,
      actionUrl: actorIsCustomer ? "../provider/appointments.html" : "../customer/bookings.html"
    });

    if (type === "BOOKING_COMPLETED" && actorIsProvider) {
      const reviewSnapshot = await db.doc(`reviews/REV_${resourceId}`).get();
      if (!reviewSnapshot.exists) {
        await createNotificationRecord({
          userId: booking.customerId,
          role: "Customer",
          title: "Share your feedback",
          message: `Your booking ${resourceId} is complete. Leave a review for ${String(booking.providerName || "your provider").slice(0, 100)}.`,
          type: "REVIEW_REMINDER",
          relatedId: resourceId,
          relatedType: "BOOKING",
          actorId,
          actionUrl: "../customer/bookings.html",
          notificationId: `REVIEW_REMINDER_${resourceId}_${actorId}_${booking.customerId}`
        });
      }
    }
    return result;
  }

  if (type.startsWith("QUOTATION_")) {
    const quotationSnapshot = await db.doc(`quotations/${resourceId}`).get();
    if (!quotationSnapshot.exists) throw new ApiError("not-found", "The quotation for this notification was not found.");
    const quotation = quotationSnapshot.data();
    const sent = type === "QUOTATION_SENT"
      && quotation.status === "SENT"
      && quotation.providerId === actorId;
    const answered = ["QUOTATION_ACCEPTED", "QUOTATION_REJECTED"].includes(type)
      && quotation.status === type.slice("QUOTATION_".length)
      && quotation.customerId === actorId;
    if (!sent && !answered) {
      throw new ApiError("permission-denied", "Only a quotation participant who made this update can notify the other participant.");
    }
    const recipientId = sent ? quotation.customerId : quotation.providerId;
    const recipientRole = sent ? "Customer" : "Service Provider";
    const title = type === "QUOTATION_SENT" ? "New quotation received"
      : type === "QUOTATION_ACCEPTED" ? "Quotation accepted" : "Quotation rejected";
    return createNotificationRecord({
      userId: recipientId,
      role: recipientRole,
      title,
      message: type === "QUOTATION_SENT"
        ? `${String(quotation.providerName || "A provider").slice(0, 100)} sent a quotation for booking ${String(quotation.bookingId || "").slice(0, 100)}.`
        : `${String(quotation.customerName || "The customer").slice(0, 100)} ${type === "QUOTATION_ACCEPTED" ? "accepted" : "rejected"} your quotation.`,
      type,
      relatedId: resourceId,
      relatedType: "QUOTATION",
      actorId,
      actionUrl: sent ? "../customer/quotations.html" : "../provider/quotations.html",
      notificationId: `${type}_${resourceId}_${actorId}_${recipientId}`
    });
  }

  if (type === "CHAT_MESSAGE") {
    const messageId = String(request.body?.messageId || "");
    if (!/^[A-Za-z0-9_-]{1,300}$/.test(messageId)) {
      throw new ApiError("invalid-argument", "A valid chat message ID is required.");
    }
    const conversationRef = db.doc(`conversations/${resourceId}`);
    const messageRef = db.doc(`conversations/${resourceId}/messages/${messageId}`);
    const [conversationSnapshot, messageSnapshot] = await Promise.all([
      conversationRef.get(),
      messageRef.get()
    ]);
    if (!conversationSnapshot.exists || !messageSnapshot.exists) {
      throw new ApiError("not-found", "The chat conversation or message could not be found.");
    }
    const conversation = conversationSnapshot.data();
    const message = messageSnapshot.data();
    if (message.senderId !== actorId || message.receiverId === actorId
      || ![conversation.customerId, conversation.providerId].includes(actorId)
      || message.receiverId !== (actorId === conversation.customerId
        ? conversation.providerId : conversation.customerId)) {
      throw new ApiError("permission-denied", "The signed-in user is not the sender of this conversation message.");
    }
    const senderName = actorId === conversation.customerId
      ? conversation.customerName : conversation.providerName;
    const recipientRole = message.receiverId === conversation.customerId ? "Customer" : "Service Provider";
    return createNotificationRecord({
      userId: message.receiverId,
      role: recipientRole,
      title: `New message from ${String(senderName || "SkillConnect user").slice(0, 100)}`,
      message: String(message.message || "").replace(/\s+/g, " ").trim().slice(0, 180),
      type,
      relatedId: resourceId,
      relatedType: "CHAT",
      actorId,
      actionUrl: `../${recipientRole === "Customer" ? "customer" : "provider"}/chat.html?conversationId=${encodeURIComponent(resourceId)}`,
      messageId,
      notificationId: `CHAT_MESSAGE_${resourceId}_${messageId}`
    });
  }

  if (type === "CUSTOMER_REVIEW") {
    const reviewSnapshot = await db.doc(`reviews/${resourceId}`).get();
    if (!reviewSnapshot.exists || reviewSnapshot.data().customerId !== actorId) {
      throw new ApiError("permission-denied", "Only the customer who wrote this review can notify the provider.");
    }
    const review = reviewSnapshot.data();
    return createNotificationRecord({
      userId: review.providerId,
      role: "Service Provider",
      title: "New customer review",
      message: `A customer left a ${Number(review.rating)}-star review for your completed booking.`,
      type,
      relatedId: resourceId,
      relatedType: "REVIEW",
      actorId,
      actionUrl: "../provider/profile.html",
      notificationId: `CUSTOMER_REVIEW_${resourceId}_${actorId}_${review.providerId}`
    });
  }

  throw new ApiError("invalid-argument", "This notification event is not supported.");
}

function serializedTimestamp(value) {
  return typeof value?.toDate === "function" ? value.toDate().toISOString() : value || null;
}

function serializeAnnouncement(snapshot) {
  const data = snapshot.data();
  return {
    ...data,
    id: snapshot.id,
    startsAt: serializedTimestamp(data.startsAt),
    endsAt: serializedTimestamp(data.endsAt),
    createdAt: serializedTimestamp(data.createdAt),
    updatedAt: serializedTimestamp(data.updatedAt)
  };
}

function auditRecord(adminId, action, recordType, recordId, status = "SUCCESS") {
  return {
    adminId,
    action,
    recordType,
    recordId: String(recordId).slice(0, 160),
    status,
    createdAt: FieldValue.serverTimestamp()
  };
}

async function readAdminSettings(request) {
  await requireAdministrator(request);
  const [general, commission] = await Promise.all([
    db.doc("platformSettings/general").get(),
    db.doc("platformSettings/commission").get()
  ]);
  const commissionData = commission.exists ? commission.data() : null;
  const now = Date.now();
  return {
    general: general.exists ? general.data() : {
      websiteName: "SkillConnect",
      websiteDescription: "",
      supportEmail: "",
      supportPhone: ""
    },
    commission: commissionData ? {
      current: commissionData.current || null,
      scheduled: commissionData.scheduled || null,
      effectivePolicy: resolveEffectiveCommissionPolicy(commissionData, now)
    } : null
  };
}

async function updateAdminGeneralSettings(request) {
  const adminId = await requireAdministrator(request);
  const settings = validateGeneralSettings(request.body, ApiError);
  const settingsRef = db.doc("platformSettings/general");
  const logRef = db.doc(`adminAuditLogs/${randomUUID()}`);
  await db.runTransaction(async transaction => {
    const current = await transaction.get(settingsRef);
    transaction.set(settingsRef, {
      ...settings,
      createdAt: current.data()?.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: adminId
    });
    transaction.create(logRef, auditRecord(adminId, "platform_settings_updated", "platformSettings", "general"));
  });
  return { general: (await settingsRef.get()).data() };
}

async function updateAdminCommissionSettings(request) {
  const adminId = await requireAdministrator(request);
  const nextPolicy = validateCommissionPolicy(request.body, ApiError);
  const settingsRef = db.doc("platformSettings/commission");
  const logRef = db.doc(`adminAuditLogs/${randomUUID()}`);
  const now = Date.now();
  const scheduled = Date.parse(nextPolicy.effectiveAt) > now;
  await db.runTransaction(async transaction => {
    const current = await transaction.get(settingsRef);
    const configuration = current.exists ? current.data() : null;
    const policy = stageCommissionPolicy(configuration, nextPolicy, now);
    transaction.set(settingsRef, {
      ...policy,
      createdAt: configuration?.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: adminId
    });
    transaction.create(logRef, auditRecord(adminId,
      scheduled ? "commission_policy_scheduled" : "commission_policy_updated",
      "platformSettings", "commission"));
  });
  return { scheduled, commission: (await settingsRef.get()).data() };
}

function parseAnnouncementFields(input, existing = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["title", "message", "visible", "startsAt", "endsAt"].includes(key))) {
    throw new ApiError("invalid-argument", "Announcement contains unsupported fields.");
  }
  const title = input.title === undefined ? existing.title : String(input.title).trim();
  const message = input.message === undefined ? existing.message : String(input.message).trim();
  const visible = input.visible === undefined ? existing.visible : input.visible;
  const startsAtValue = input.startsAt === undefined
    ? existing.startsAt : input.startsAt ? new Date(input.startsAt) : null;
  const endsAtValue = input.endsAt === undefined
    ? existing.endsAt : input.endsAt ? new Date(input.endsAt) : null;
  if (typeof title !== "string" || !title || title.length > 120
    || typeof message !== "string" || !message || message.length > 1000
    || typeof visible !== "boolean"
    || (startsAtValue && Number.isNaN(startsAtValue.getTime?.()))
    || (endsAtValue && Number.isNaN(endsAtValue.getTime?.()))
    || (startsAtValue && endsAtValue && endsAtValue <= startsAtValue)) {
    throw new ApiError("invalid-argument", "Enter a title, message, visibility, and valid announcement dates.");
  }
  const toTimestamp = value => value instanceof Date
    ? Timestamp.fromDate(value)
    : value || null;
  return {
    title,
    message,
    visible,
    startsAt: toTimestamp(startsAtValue),
    endsAt: toTimestamp(endsAtValue)
  };
}

async function listAdminAnnouncements(request) {
  await requireAdministrator(request);
  const snapshot = await db.collection("platformAnnouncements").limit(200).get();
  return {
    announcements: snapshot.docs.map(serializeAnnouncement)
      .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")))
  };
}

async function createAdminAnnouncement(request) {
  const adminId = await requireAdministrator(request);
  const fields = parseAnnouncementFields(request.body);
  const announcementId = randomUUID();
  const announcementRef = db.doc(`platformAnnouncements/${announcementId}`);
  const logRef = db.doc(`adminAuditLogs/${randomUUID()}`);
  const now = FieldValue.serverTimestamp();
  await db.runTransaction(async transaction => {
    transaction.create(announcementRef, {
      ...fields,
      createdBy: adminId,
      createdAt: now,
      updatedAt: now
    });
    transaction.create(logRef, auditRecord(adminId, "announcement_created", "platformAnnouncements", announcementId));
  });
  const snapshot = await announcementRef.get();
  return { announcement: serializeAnnouncement(snapshot) };
}

async function updateAdminAnnouncement(request) {
  const adminId = await requireAdministrator(request);
  const announcementId = requireModuleId(request.params.announcementId, "announcement ID");
  const announcementRef = db.doc(`platformAnnouncements/${announcementId}`);
  const logRef = db.doc(`adminAuditLogs/${randomUUID()}`);
  await db.runTransaction(async transaction => {
    const current = await transaction.get(announcementRef);
    if (!current.exists) throw new ApiError("not-found", "Announcement was not found.");
    transaction.update(announcementRef, {
      ...parseAnnouncementFields(request.body, current.data()),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: adminId
    });
    transaction.create(logRef, auditRecord(adminId, "announcement_updated", "platformAnnouncements", announcementId));
  });
  return { announcement: serializeAnnouncement(await announcementRef.get()) };
}

async function submitAccountDeletionRequest(request) {
  const uid = requireUser(request);
  const body = request.body || {};
  if (Object.keys(body).some(key => key !== "reason")
    || (body.reason !== undefined && typeof body.reason !== "string")
    || String(body.reason || "").length > 1000) {
    throw new ApiError("invalid-argument", "The deletion request may include an optional reason of up to 1,000 characters.");
  }
  const profile = await db.doc(`users/${uid}`).get();
  const role = String(profile.data()?.role || "");
  if (!profile.exists || !["Customer", "Service Provider"].includes(role)) {
    throw new ApiError("permission-denied", "Only a customer or provider account can submit an account-deletion request.");
  }
  const requestRef = db.doc(`accountDeletionRequests/${uid}`);
  const result = await db.runTransaction(async transaction => {
    const current = await transaction.get(requestRef);
    if (current.exists && ["PENDING", "APPROVED"].includes(current.data().status)) {
      return current.data();
    }
    const data = {
      uid,
      role,
      status: "PENDING",
      reason: String(body.reason || "").trim(),
      requestedAt: FieldValue.serverTimestamp(),
      ...(current.exists ? {
        reviewedAt: FieldValue.delete(),
        reviewedBy: FieldValue.delete(),
        adminNote: FieldValue.delete()
      } : {})
    };
    transaction.set(requestRef, data, { merge: current.exists });
    return data;
  });
  const saved = await requestRef.get();
  return { request: { ...result, ...saved.data(), id: uid, requestedAt: serializedTimestamp(saved.data()?.requestedAt) } };
}

async function getAccountDeletionRequest(request) {
  const uid = requireUser(request);
  const snapshot = await db.doc(`accountDeletionRequests/${uid}`).get();
  if (!snapshot.exists) return { request: null };
  const data = snapshot.data();
  return { request: { ...data, id: uid, requestedAt: serializedTimestamp(data.requestedAt) } };
}

async function listAccountDeletionRequests(request) {
  await requireAdministrator(request);
  const snapshot = await db.collection("accountDeletionRequests")
    .orderBy("requestedAt", "desc")
    .limit(200)
    .get();
  return {
    requests: snapshot.docs.map(item => ({
      ...item.data(),
      id: item.id,
      requestedAt: serializedTimestamp(item.data().requestedAt),
      reviewedAt: serializedTimestamp(item.data().reviewedAt)
    })).sort((left, right) =>
      String(right.requestedAt || "").localeCompare(String(left.requestedAt || "")))
  };
}

async function reviewAccountDeletionRequest(request) {
  const adminId = await requireAdministrator(request);
  const uid = String(request.params.uid || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new ApiError("invalid-argument", "A valid account ID is required.");
  const body = request.body || {};
  if (Object.keys(body).some(key => !["status", "adminNote"].includes(key))
    || !["APPROVED", "REJECTED"].includes(body.status)
    || (body.adminNote !== undefined && typeof body.adminNote !== "string")
    || String(body.adminNote || "").length > 500) {
    throw new ApiError("invalid-argument", "Choose APPROVED or REJECTED and provide an optional note of up to 500 characters.");
  }
  const requestRef = db.doc(`accountDeletionRequests/${uid}`);
  const logRef = db.doc(`adminAuditLogs/${randomUUID()}`);
  await db.runTransaction(async transaction => {
    const current = await transaction.get(requestRef);
    if (!current.exists) throw new ApiError("not-found", "Account-deletion request was not found.");
    if (current.data().status !== "PENDING") {
      throw new ApiError("failed-precondition", "This account-deletion request has already been reviewed.");
    }
    transaction.update(requestRef, {
      status: body.status,
      adminNote: String(body.adminNote || "").trim(),
      reviewedBy: adminId,
      reviewedAt: FieldValue.serverTimestamp()
    });
    transaction.create(logRef, auditRecord(adminId, `account_deletion_${body.status.toLowerCase()}`, "accountDeletionRequests", uid));
  });
  const reviewedRequest = await requestRef.get();
  let notificationWarning = "";
  try {
    await createNotificationRecord({
      userId: uid,
      role: reviewedRequest.data().role,
      title: "Account deletion request reviewed",
      message: body.status === "APPROVED"
        ? "Your request was reviewed. SkillConnect will contact you about the next steps."
        : "Your account-deletion request was not approved. Review the status in Settings or contact support.",
      type: "ACCOUNT_DELETION_REVIEWED",
      relatedId: uid,
      relatedType: "ACCOUNT",
      actorId: adminId,
      actionUrl: reviewedRequest.data().role === "Customer"
        ? "../customer/settings.html" : "../provider/settings.html",
      notificationId: `ACCOUNT_DELETION_REVIEWED_${uid}_${reviewedRequest.data().reviewedAt?.toMillis?.() || Date.now()}`
    });
  } catch (error) {
    console.error("Account-deletion request was reviewed, but its notification failed:", {
      uid,
      error: errorText(error)
    });
    notificationWarning = "The request decision was saved, but the account owner could not be notified.";
  }
  return {
    request: { id: uid, status: body.status },
    ...(notificationWarning ? { notificationWarning } : {})
  };
}

async function listAdminAuditLogs(request) {
  await requireAdministrator(request);
  const snapshot = await db.collection("adminAuditLogs")
    .orderBy("createdAt", "desc")
    .limit(100)
    .get();
  return {
    entries: snapshot.docs.map(item => ({
      ...item.data(),
      id: item.id,
      createdAt: serializedTimestamp(item.data().createdAt)
    }))
  };
}

function getRazorpay() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
  const mode = String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase();
  const expectedPrefix = mode === "test" ? "rzp_test_" : mode === "live" ? "rzp_live_" : "";
  if (!keyId || !keySecret || !expectedPrefix || !keyId.startsWith(expectedPrefix)) {
    throw new ApiError(
      "failed-precondition",
      "Online payments are not configured correctly. Choose Cash on Delivery or contact support."
    );
  }

  return { client: new Razorpay({ key_id: keyId, key_secret: keySecret }), keyId };
}

async function authenticate(request, _response, next) {
  const authorization = request.get("authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    next(new ApiError("unauthenticated", "Sign in before starting payment."));
    return;
  }
  try {
    request.user = await getAuth().verifyIdToken(token);
    next();
  } catch (error) {
    console.warn("Payment API rejected an invalid Firebase ID token:", errorText(error));
    next(new ApiError("unauthenticated", "Your sign-in could not be verified. Sign in again."));
  }
}

async function requireProfileImageRole(userId, role) {
  const profile = await db.doc(`users/${userId}`).get();
  if (!profile.exists || profile.data()?.role !== role) {
    const accountType = role === "Customer" ? "customer" : "Service Provider";
    throw new ApiError("permission-denied", `A ${accountType} account is required to manage a profile photo.`);
  }
}

async function saveProfileImage(request, role) {
  const userId = requireUser(request);
  await requireProfileImageRole(userId, role);
  const contentType = String(request.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const buffer = request.body;
  const type = detectCustomerProfileImageType(buffer, contentType);
  if (!type) {
    throw new ApiError("invalid-argument", "Choose a valid JPEG, PNG, or WebP image.");
  }
  if (buffer.length > 2 * 1024 * 1024) {
    throw new ApiError("invalid-argument", role === "Customer"
      ? "Profile images must be 2 MiB or smaller."
      : "Profile photos must be 2 MiB or smaller.");
  }

  await mkdir(profileUploadDirectory, { recursive: true });
  const fileName = customerProfileImageFileName(userId, type);
  const destination = path.join(profileUploadDirectory, fileName);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, buffer, { flag: "wx" });
    await rename(temporary, destination);
    for (const extension of ["jpg", "png", "webp"]) {
      const oldFile = path.join(profileUploadDirectory, `${createHash("sha256").update(userId).digest("hex")}.${extension}`);
      if (oldFile !== destination) await rm(oldFile, { force: true });
    }
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return { contentType: type };
}

async function readProfileImage(request, response, role) {
  const userId = requireUser(request);
  await requireProfileImageRole(userId, role);
  const digest = createHash("sha256").update(userId).digest("hex");
  for (const [extension, contentType] of [["jpg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]) {
    const filePath = path.join(profileUploadDirectory, `${digest}.${extension}`);
    try {
      const image = await readFile(filePath);
      response.set("Cache-Control", "private, no-store");
      response.type(contentType).send(image);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw new ApiError("not-found", "No profile photo has been uploaded.");
}

async function saveCustomerProfileImage(request) {
  return saveProfileImage(request, "Customer");
}

async function readCustomerProfileImage(request, response) {
  return readProfileImage(request, response, "Customer");
}

async function saveProviderProfileImage(request) {
  return saveProfileImage(request, "Service Provider");
}

async function readProviderProfileImage(request, response) {
  return readProfileImage(request, response, "Service Provider");
}

function asyncRoute(handler) {
  return (request, response, next) => {
    Promise.resolve(handler(request, response)).catch(next);
  };
}

function historyEntry(action, userId, reference, reason) {
  return {
    action,
    by: userId,
    at: new Date().toISOString(),
    ...(reference ? { reference } : {}),
    ...(reason ? { reason } : {})
  };
}

async function releaseVerification(orderRef, paymentId) {
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(orderRef);
    if (snapshot.exists
      && snapshot.data().status === "VERIFYING"
      && snapshot.data().verificationPaymentId === paymentId) {
      transaction.update(orderRef, {
        status: "CREATED",
        verificationPaymentId: FieldValue.delete(),
        verificationStartedAt: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
  });
}

export async function createRazorpayOrder(request) {
  const userId = requireUser(request);
  const bookingId = requireBookingId(request.body?.bookingId);
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const orderRef = db.doc(`paymentOrders/${bookingId}`);
  const { client, keyId } = getRazorpay();
  const initialBooking = await bookingRef.get();
  if (!initialBooking.exists) {
    throw new ApiError("not-found", "This booking is no longer available.");
  }
  const amountPaise = Math.round(Number(initialBooking.data().amount) * 100);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100 || amountPaise > 1000000000) {
    throw new ApiError("failed-precondition", "This booking has an invalid payment amount.");
  }

  const requestId = randomUUID();
  const orderState = await db.runTransaction(async transaction => {
    const [bookingSnapshot, orderSnapshot] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(orderRef)
    ]);
    if (!bookingSnapshot.exists) {
      throw new ApiError("not-found", "This booking is no longer available.");
    }
    const booking = bookingSnapshot.data();
    if (booking.customerId !== userId) {
      throw new ApiError("permission-denied", "You can only pay for your own booking.");
    }
    if (booking.paymentMethod !== "Online"
      || booking.status !== "PENDING"
      || booking.paymentStatus !== "PENDING"
      || Math.round(Number(booking.amount) * 100) !== amountPaise) {
      throw new ApiError("failed-precondition", "This booking is not awaiting online payment.");
    }

    if (orderSnapshot.exists) {
      const current = orderSnapshot.data();
      if (current.status === "CREATED" && current.orderId) {
        if (current.userId !== userId || current.amountPaise !== amountPaise) {
          throw new ApiError("failed-precondition", "This payment order does not match the booking.");
        }
        return { reuse: true, orderId: current.orderId, amountPaise: current.amountPaise };
      }
      if (current.status === "CREATING"
        && Date.now() - current.createdAt.toMillis() < 3 * 60 * 1000) {
        throw new ApiError("aborted", "A payment order is already being created. Please wait.");
      }
      if (current.status !== "CREATING") {
        throw new ApiError("failed-precondition", "This booking already has a payment in progress.");
      }
    }

    transaction.set(orderRef, {
      bookingId,
      userId,
      amount: booking.amount,
      amountPaise,
      currency: "INR",
      status: "CREATING",
      requestId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return { reuse: false, amountPaise };
  });

  if (orderState.reuse) {
    return {
      keyId,
      orderId: orderState.orderId,
      amount: orderState.amountPaise,
      currency: "INR",
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  }

  try {
    const order = await client.orders.create({
      amount: orderState.amountPaise,
      currency: "INR",
      receipt: bookingId,
      notes: { bookingId, userId }
    });
    const bookingSnapshot = await bookingRef.get();
    if (!bookingSnapshot.exists
      || bookingSnapshot.data().status !== "PENDING"
      || bookingSnapshot.data().paymentStatus !== "PENDING") {
      await orderRef.delete();
      throw new ApiError("failed-precondition", "This booking was cancelled before payment started.");
    }
    await orderRef.update({
      orderId: order.id,
      status: "CREATED",
      updatedAt: FieldValue.serverTimestamp()
    });
    return {
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  } catch (error) {
    const current = await orderRef.get();
    if (current.exists && current.data().requestId === requestId) {
      await orderRef.delete();
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay order creation failed:", { bookingId, error: errorText(error) });
    const failure = razorpayOrderFailure(error);
    throw new ApiError(failure.code, failure.message);
  }
}

export async function verifyRazorpayPayment(request) {
  const userId = requireUser(request);
  const bookingId = requireBookingId(request.body?.bookingId);
  const orderId = request.body?.razorpay_order_id;
  const paymentId = request.body?.razorpay_payment_id;
  const signature = request.body?.razorpay_signature;
  if (typeof orderId !== "string" || typeof paymentId !== "string"
    || orderId.length > 100 || paymentId.length > 100) {
    throw new ApiError("invalid-argument", "Razorpay returned an invalid payment confirmation.");
  }

  const { client } = getRazorpay();
  if (!signatureMatches(
    process.env.RAZORPAY_KEY_SECRET,
    `${orderId}|${paymentId}`,
    signature
  )) {
    throw new ApiError("permission-denied", "Razorpay payment signature verification failed.");
  }

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const orderRef = db.doc(`paymentOrders/${bookingId}`);
  const transactionRef = db.doc(`transactions/${bookingId}`);
  const commissionRef = db.doc(`commissions/COM${bookingId}`);
  const initialBookingSnapshot = await bookingRef.get();
  if (!initialBookingSnapshot.exists) {
    throw new ApiError("not-found", "The booking for this payment was not found.");
  }
  let categoryRef;
  try {
    categoryRef = await resolveBookingCategoryRef(db, initialBookingSnapshot.data());
  } catch (error) {
    throw new ApiError("failed-precondition", error.message);
  }
  const claim = await db.runTransaction(async transaction => {
    const [bookingSnapshot, orderSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(bookingRef),
      transaction.get(orderRef),
      transaction.get(transactionRef)
    ]);
    if (!bookingSnapshot.exists || !orderSnapshot.exists) {
      throw new ApiError("not-found", "The payment order for this booking was not found.");
    }
    const booking = bookingSnapshot.data();
    const order = orderSnapshot.data();
    if (booking.customerId !== userId || order.userId !== userId) {
      throw new ApiError("permission-denied", "You can only verify your own payment.");
    }
    if (order.orderId !== orderId || order.amountPaise !== Math.round(Number(booking.amount) * 100)) {
      throw new ApiError("failed-precondition", "The Razorpay order does not match this booking.");
    }
    if (paymentSnapshot.exists
      && paymentSnapshot.data().status === "PAID"
      && paymentSnapshot.data().razorpayPaymentId === paymentId) {
      return { alreadyPaid: true, bookingCancelled: booking.status === "CANCELLED" };
    }
    if (order.status === "VERIFIED") {
      throw new ApiError("already-exists", "This booking already has a verified payment.");
    }
    if (booking.paymentMethod !== "Online" || booking.paymentStatus !== "PENDING"
      || !["PENDING", "CANCELLED"].includes(booking.status)) {
      throw new ApiError("failed-precondition", "This booking is no longer awaiting payment.");
    }
    if (order.status === "VERIFYING") {
      const started = order.verificationStartedAt?.toMillis?.() || Date.now();
      if (order.verificationPaymentId !== paymentId || Date.now() - started < 2 * 60 * 1000) {
        throw new ApiError("aborted", "Payment verification is already in progress. Please wait.");
      }
    } else if (order.status !== "CREATED") {
      throw new ApiError("failed-precondition", "This Razorpay order is not ready for verification.");
    }
    transaction.update(orderRef, {
      status: "VERIFYING",
      verificationPaymentId: paymentId,
      verificationStartedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return {
      alreadyPaid: false,
      amountPaise: order.amountPaise,
      bookingCancelled: booking.status === "CANCELLED"
    };
  });

  if (claim.alreadyPaid) {
    return {
      status: claim.bookingCancelled ? "PAID_CANCELLED" : "PAID",
      bookingId
    };
  }

  let capturedPayment;
  try {
    let payment = await client.payments.fetch(paymentId);
    if (payment.order_id !== orderId || payment.amount !== claim.amountPaise
      || payment.currency !== "INR") {
      throw new ApiError("failed-precondition", "The Razorpay payment amount does not match this booking.");
    }
    if (payment.status === "authorized") {
      if (claim.bookingCancelled) {
        await releaseVerification(orderRef, paymentId);
        throw new ApiError(
          "failed-precondition",
          "This booking was cancelled before payment capture. The authorization was not captured."
        );
      }
      payment = await client.payments.capture(paymentId, claim.amountPaise, "INR");
    }
    if (payment.status !== "captured") {
      throw new ApiError("failed-precondition", "Razorpay has not captured this payment.");
    }
    capturedPayment = payment;
  } catch (error) {
    if (error instanceof ApiError || error?.statusCode) {
      await releaseVerification(orderRef, paymentId);
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay payment verification failed:", { bookingId, paymentId, error: errorText(error) });
    throw new ApiError(
      "unavailable",
      "Razorpay could not confirm the payment. Do not retry a new payment; please try verification again."
    );
  }

  try {
    await db.runTransaction(async transaction => {
      const commissionPolicyRef = db.doc("platformSettings/commission");
      const [bookingSnapshot, orderSnapshot, paymentSnapshot, categorySnapshot, commissionSnapshot, commissionPolicySnapshot] = await Promise.all([
        transaction.get(bookingRef),
        transaction.get(orderRef),
        transaction.get(transactionRef),
        transaction.get(categoryRef),
        transaction.get(commissionRef),
        transaction.get(commissionPolicyRef)
      ]);
      if (!bookingSnapshot.exists || !orderSnapshot.exists) {
        throw new ApiError("not-found", "The booking changed during payment verification.");
      }
      const booking = bookingSnapshot.data();
      const order = orderSnapshot.data();
      if (paymentSnapshot.exists
        && paymentSnapshot.data().status === "PAID"
        && paymentSnapshot.data().razorpayPaymentId === paymentId) return;
      if (booking.customerId !== userId || booking.paymentStatus !== "PENDING"
        || !["PENDING", "CANCELLED"].includes(booking.status) || order.status !== "VERIFYING"
        || order.verificationPaymentId !== paymentId
        || (booking.categoryId && booking.categoryId !== categoryRef.id)
        || !categorySnapshot.exists
        || commissionSnapshot.exists
        || capturedPayment.amount !== order.amountPaise) {
        throw new ApiError("failed-precondition", "The booking changed before payment could be recorded.");
      }

      const now = FieldValue.serverTimestamp();
      const commission = buildBookingCommission({
        booking,
        category: { ...categorySnapshot.data(), id: categorySnapshot.id },
        bookingId,
        paymentId,
        amountPaise: order.amountPaise,
        createdAt: now,
        commissionPolicy: resolveEffectiveCommissionPolicy(commissionPolicySnapshot.data())
      });
      const [customerSettingsSnapshot, providerSettingsSnapshot] = await Promise.all([
        transaction.get(db.doc(`userSettings/${booking.customerId}`)),
        transaction.get(db.doc(`providerSettings/${booking.providerId}`))
      ]);
      transaction.update(bookingRef, { paymentStatus: "PAID", updatedAt: now });
      transaction.create(transactionRef, {
        bookingId,
        userId,
        customerName: booking.customerName,
        providerId: booking.providerId,
        providerName: booking.providerName,
        amount: booking.amount,
        currency: "INR",
        paymentMethod: "Online",
        gateway: "razorpay",
        status: "PAID",
        categoryId: commission.categoryId,
        serviceCategory: commission.serviceCategory,
        serviceAmount: commission.serviceAmount,
        commissionPercentage: commission.commissionPercentage,
        commissionAmount: commission.commissionAmount,
        providerEarnings: commission.providerEarnings,
        commissionStatus: commission.commissionStatus,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        history: [historyEntry("PAYMENT_VERIFIED", userId, paymentId)],
        createdAt: now,
        updatedAt: now
      });
      transaction.create(commissionRef, commission);
      transaction.update(orderRef, {
        status: "VERIFIED",
        verificationPaymentId: paymentId,
        verifiedAt: now,
        updatedAt: now
      });
      const customerNotification = trustedNotification({
        userId: booking.customerId,
        title: "Payment completed",
        message: `Payment for booking ${bookingId} was verified successfully.`,
        type: "PAYMENT_COMPLETED",
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: userId,
        actionUrl: "/customer/bookings.html",
        now
      });
      const providerNotification = trustedNotification({
        userId: booking.providerId,
        title: "Payment received",
        message: `Payment of ₹${Number(booking.amount).toFixed(2)} was received for booking ${bookingId}.`,
        type: "PAYMENT_RECEIVED",
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: userId,
        actionUrl: "/provider/earnings.html",
        now
      });
      if (notificationPreferenceEnabled(customerSettingsSnapshot.data(), "Customer", "PAYMENT_COMPLETED")) {
        transaction.create(customerNotification.ref, customerNotification.data);
      }
      if (notificationPreferenceEnabled(providerSettingsSnapshot.data(), "Service Provider", "PAYMENT_RECEIVED")) {
        transaction.create(providerNotification.ref, providerNotification.data);
      }
    });
    const finalBooking = await bookingRef.get();
    return {
      status: finalBooking.data()?.status === "CANCELLED" ? "PAID_CANCELLED" : "PAID",
      bookingId
    };
  } catch (error) {
    console.error("Verified payment could not be written to Firestore:", {
      bookingId,
      paymentId,
      error: errorText(error)
    });
    throw error instanceof ApiError
      ? error
      : new ApiError("unavailable", "Payment was captured, but its booking record is still being finalized. Retry verification.");
  }
}

export async function createQuotationPaymentOrder(request) {
  const userId = requireUser(request);
  const quotationId = requireQuotationId(request.body?.quotationId);
  const quotationRef = db.doc(`quotations/${quotationId}`);
  const orderRef = db.doc(`quotationPaymentOrders/${quotationId}`);
  const { client, keyId } = getRazorpay();
  const initialQuotation = await quotationRef.get();
  if (!initialQuotation.exists) {
    throw new ApiError("not-found", "This quotation is no longer available.");
  }
  const amountPaise = validPrice(initialQuotation.data().grandTotal);
  const requestId = randomUUID();
  const orderState = await db.runTransaction(async transaction => {
    const [quotationSnapshot, orderSnapshot] = await Promise.all([
      transaction.get(quotationRef),
      transaction.get(orderRef)
    ]);
    if (!quotationSnapshot.exists) {
      throw new ApiError("not-found", "This quotation is no longer available.");
    }
    const quotation = quotationSnapshot.data();
    const bookingRef = db.doc(`bookings/${quotation.bookingId}`);
    const bookingSnapshot = await transaction.get(bookingRef);
    if (quotation.customerId !== userId) {
      throw new ApiError("permission-denied", "You can only pay for your own quotation.");
    }
    if (quotation.status !== "ACCEPTED" || quotation.paymentMethod !== "Online"
      || quotation.paymentStatus !== "UNPAID"
      || Math.round(Number(quotation.grandTotal) * 100) !== amountPaise) {
      throw new ApiError("failed-precondition", "Only an accepted, unpaid online quotation can be paid.");
    }
    if (!bookingSnapshot.exists) {
      throw new ApiError("not-found", "The booking linked to this quotation is unavailable.");
    }
    const booking = bookingSnapshot.data();
    if (booking.bookingType === "DIRECT"
      && (booking.customerId !== userId || booking.providerId !== quotation.providerId
        || booking.status !== "ACCEPTED" || booking.acceptedQuotationId !== quotationId
        || booking.paymentMethod !== "Online" || booking.paymentStatus !== "PENDING"
        || booking.amount !== quotation.grandTotal)) {
      throw new ApiError("failed-precondition", "The direct booking is not awaiting payment for this quotation.");
    }

    if (orderSnapshot.exists) {
      const current = orderSnapshot.data();
      if (current.status === "CREATED" && current.orderId) {
        if (current.userId !== userId || current.amountPaise !== amountPaise) {
          throw new ApiError("failed-precondition", "This payment order does not match the quotation.");
        }
        return { reuse: true, orderId: current.orderId, amountPaise: current.amountPaise };
      }
      if (current.status === "CREATING"
        && Date.now() - current.createdAt.toMillis() < 3 * 60 * 1000) {
        throw new ApiError("aborted", "A quotation payment order is already being created. Please wait.");
      }
      if (current.status !== "CREATING") {
        throw new ApiError("failed-precondition", "This quotation already has a payment in progress.");
      }
    }

    transaction.set(orderRef, {
      quotationId,
      bookingId: quotation.bookingId,
      userId,
      amount: quotation.grandTotal,
      amountPaise,
      currency: "INR",
      status: "CREATING",
      requestId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return { reuse: false, amountPaise };
  });

  if (orderState.reuse) {
    return {
      keyId,
      orderId: orderState.orderId,
      amount: orderState.amountPaise,
      currency: "INR",
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  }

  try {
    const order = await client.orders.create({
      amount: orderState.amountPaise,
      currency: "INR",
      receipt: `Q${createHash("sha256").update(quotationId).digest("hex").slice(0, 39)}`,
      notes: { quotationId, bookingId: initialQuotation.data().bookingId, userId }
    });
    await db.runTransaction(async transaction => {
      const [currentOrder, currentQuotation] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(quotationRef)
      ]);
      if (!currentQuotation.exists) {
        throw new ApiError("not-found", "This quotation is no longer available.");
      }
      const currentBookingRef = db.doc(`bookings/${currentQuotation.data().bookingId}`);
      const currentBookingSnapshot = await transaction.get(currentBookingRef);
      if (!currentBookingSnapshot.exists) {
        throw new ApiError("not-found", "The booking linked to this quotation is unavailable.");
      }
      if (!currentOrder.exists || currentOrder.data().requestId !== requestId
        || currentOrder.data().status !== "CREATING") {
        throw new ApiError("aborted", "The quotation payment order changed while it was being created.");
      }
      if (!currentQuotation.exists || currentQuotation.data().status !== "ACCEPTED"
        || currentQuotation.data().paymentMethod !== "Online"
        || currentQuotation.data().paymentStatus !== "UNPAID") {
        throw new ApiError("failed-precondition", "This quotation changed before payment started.");
      }
      const currentBooking = currentBookingSnapshot.data();
      if (currentBooking?.bookingType === "DIRECT"
        && (currentBooking.customerId !== userId
          || currentBooking.providerId !== currentQuotation.data().providerId
          || currentBooking.status !== "ACCEPTED"
          || currentBooking.acceptedQuotationId !== quotationId
          || currentBooking.paymentMethod !== "Online"
          || currentBooking.paymentStatus !== "PENDING"
          || currentBooking.amount !== currentQuotation.data().grandTotal)) {
        throw new ApiError("failed-precondition", "The direct booking changed before payment started.");
      }
      transaction.update(orderRef, {
        orderId: order.id,
        status: "CREATED",
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    return {
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      mode: String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase()
    };
  } catch (error) {
    const current = await orderRef.get();
    if (current.exists && current.data().requestId === requestId) {
      await orderRef.delete();
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay quotation order creation failed:", {
      quotationId,
      error: errorText(error)
    });
    const failure = razorpayOrderFailure(error);
    throw new ApiError(failure.code, failure.message);
  }
}

export async function verifyQuotationRazorpayPayment(request) {
  const userId = requireUser(request);
  const quotationId = requireQuotationId(request.body?.quotationId);
  const orderId = request.body?.razorpay_order_id;
  const paymentId = request.body?.razorpay_payment_id;
  const signature = request.body?.razorpay_signature;
  if (typeof orderId !== "string" || typeof paymentId !== "string"
    || orderId.length > 100 || paymentId.length > 100) {
    throw new ApiError("invalid-argument", "Razorpay returned an invalid quotation payment confirmation.");
  }

  const { client } = getRazorpay();
  if (!signatureMatches(
    process.env.RAZORPAY_KEY_SECRET,
    `${orderId}|${paymentId}`,
    signature
  )) {
    throw new ApiError("permission-denied", "Razorpay payment signature verification failed.");
  }

  const quotationRef = db.doc(`quotations/${quotationId}`);
  const orderRef = db.doc(`quotationPaymentOrders/${quotationId}`);
  const paymentRef = db.doc(`quotationPayments/${quotationId}`);
  const claim = await db.runTransaction(async transaction => {
    const [quotationSnapshot, orderSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(quotationRef),
      transaction.get(orderRef),
      transaction.get(paymentRef)
    ]);
    if (!quotationSnapshot.exists || !orderSnapshot.exists) {
      throw new ApiError("not-found", "The payment order for this quotation was not found.");
    }
    const quotation = quotationSnapshot.data();
    const order = orderSnapshot.data();
    if (quotation.customerId !== userId || order.userId !== userId) {
      throw new ApiError("permission-denied", "You can only verify your own quotation payment.");
    }
    if (order.orderId !== orderId
      || order.amountPaise !== Math.round(Number(quotation.grandTotal) * 100)) {
      throw new ApiError("failed-precondition", "The Razorpay order does not match this quotation.");
    }
    if (paymentSnapshot.exists && paymentSnapshot.data().status === "PAID"
      && paymentSnapshot.data().razorpayPaymentId === paymentId) {
      return { alreadyPaid: true, amountPaise: order.amountPaise };
    }
    const bookingRef = db.doc(`bookings/${quotation.bookingId}`);
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists) {
      throw new ApiError("not-found", "The booking linked to this quotation is unavailable.");
    }
    const booking = bookingSnapshot.data();
    const directBooking = booking.bookingType === "DIRECT";
    if (directBooking
      && (booking.customerId !== userId || booking.providerId !== quotation.providerId
        || booking.status !== "ACCEPTED" || booking.acceptedQuotationId !== quotationId
        || booking.paymentMethod !== "Online" || booking.paymentStatus !== "PENDING"
        || booking.amount !== quotation.grandTotal)) {
      throw new ApiError("failed-precondition", "The direct booking is no longer awaiting this payment.");
    }
    if (order.status === "VERIFIED") {
      throw new ApiError("already-exists", "This quotation already has a verified payment.");
    }
    if (quotation.status !== "ACCEPTED" || quotation.paymentMethod !== "Online"
      || quotation.paymentStatus !== "UNPAID") {
      throw new ApiError("failed-precondition", "This quotation is not awaiting online payment.");
    }
    if (order.status === "VERIFYING") {
      const started = order.verificationStartedAt?.toMillis?.() || Date.now();
      if (order.verificationPaymentId !== paymentId || Date.now() - started < 2 * 60 * 1000) {
        throw new ApiError("aborted", "Quotation payment verification is already in progress. Please wait.");
      }
    } else if (order.status !== "CREATED") {
      throw new ApiError("failed-precondition", "This Razorpay quotation order is not ready for verification.");
    }
    transaction.update(orderRef, {
      status: "VERIFYING",
      verificationPaymentId: paymentId,
      verificationStartedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    return {
      alreadyPaid: false,
      amountPaise: order.amountPaise,
      bookingId: quotation.bookingId,
      directBookingId: directBooking ? quotation.bookingId : null
    };
  });

  if (claim.alreadyPaid) return { status: "PAID", quotationId };

  const commissionBookingRef = db.doc(`bookings/${claim.bookingId}`);
  const commissionBookingSnapshot = await commissionBookingRef.get();
  if (!commissionBookingSnapshot.exists) {
    throw new ApiError("not-found", "The booking linked to this payment is unavailable.");
  }
  let categoryRef;
  try {
    categoryRef = await resolveBookingCategoryRef(db, commissionBookingSnapshot.data());
  } catch (error) {
    await releaseVerification(orderRef, paymentId);
    throw new ApiError("failed-precondition", error.message);
  }
  const commissionRef = db.doc(`commissions/COM${claim.bookingId}`);
  const bookingTransactionRef = db.doc(`transactions/${claim.bookingId}`);

  let capturedPayment;
  try {
    let payment = await client.payments.fetch(paymentId);
    if (payment.order_id !== orderId || payment.amount !== claim.amountPaise
      || payment.currency !== "INR") {
      throw new ApiError("failed-precondition", "The Razorpay payment amount does not match this quotation.");
    }
    if (payment.status === "authorized") {
      payment = await client.payments.capture(paymentId, claim.amountPaise, "INR");
    }
    if (payment.status !== "captured") {
      throw new ApiError("failed-precondition", "Razorpay has not captured this quotation payment.");
    }
    capturedPayment = payment;
  } catch (error) {
    if (error instanceof ApiError || error?.statusCode) {
      await releaseVerification(orderRef, paymentId);
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay quotation payment verification failed:", {
      quotationId,
      paymentId,
      error: errorText(error)
    });
    throw new ApiError(
      "unavailable",
      "Razorpay could not confirm the quotation payment. Please retry verification."
    );
  }

  try {
    await db.runTransaction(async transaction => {
      const commissionPolicyRef = db.doc("platformSettings/commission");
      const [quotationSnapshot, orderSnapshot, paymentSnapshot, bookingSnapshot, categorySnapshot, commissionSnapshot, bookingTransactionSnapshot, commissionPolicySnapshot] = await Promise.all([
        transaction.get(quotationRef),
        transaction.get(orderRef),
        transaction.get(paymentRef),
        transaction.get(commissionBookingRef),
        transaction.get(categoryRef),
        transaction.get(commissionRef),
        transaction.get(bookingTransactionRef),
        transaction.get(commissionPolicyRef)
      ]);
      if (!quotationSnapshot.exists || !orderSnapshot.exists) {
        throw new ApiError("not-found", "The quotation changed during payment verification.");
      }
      const quotation = quotationSnapshot.data();
      const order = orderSnapshot.data();
      if (paymentSnapshot.exists && paymentSnapshot.data().status === "PAID"
        && paymentSnapshot.data().razorpayPaymentId === paymentId) return;
      if (quotation.customerId !== userId || quotation.status !== "ACCEPTED"
        || quotation.paymentMethod !== "Online" || quotation.paymentStatus !== "UNPAID"
        || order.status !== "VERIFYING" || order.verificationPaymentId !== paymentId
        || !bookingSnapshot.exists
        || !categorySnapshot.exists
        || commissionSnapshot.exists
        || (claim.directBookingId && bookingTransactionSnapshot.exists)
        || (bookingSnapshot.data().categoryId && bookingSnapshot.data().categoryId !== categoryRef.id)
        || capturedPayment.amount !== order.amountPaise) {
        throw new ApiError("failed-precondition", "The quotation changed before payment could be recorded.");
      }
      const booking = bookingSnapshot.data();
      const [customerSettingsSnapshot, providerSettingsSnapshot] = await Promise.all([
        transaction.get(db.doc(`userSettings/${quotation.customerId}`)),
        transaction.get(db.doc(`providerSettings/${quotation.providerId}`))
      ]);
      if (claim.directBookingId) {
        if (!bookingSnapshot?.exists || booking.bookingType !== "DIRECT"
          || booking.customerId !== userId || booking.providerId !== quotation.providerId
          || booking.status !== "ACCEPTED" || booking.acceptedQuotationId !== quotationId
          || booking.paymentMethod !== "Online" || booking.paymentStatus !== "PENDING"
          || booking.amount !== quotation.grandTotal) {
          throw new ApiError("failed-precondition", "The direct booking changed before payment could be recorded.");
        }
        transaction.update(commissionBookingRef, {
          status: "CONFIRMED",
          paymentStatus: "PAID",
          updatedAt: FieldValue.serverTimestamp()
        });
      }

      const now = FieldValue.serverTimestamp();
      const commission = buildBookingCommission({
        booking,
        category: { ...categorySnapshot.data(), id: categorySnapshot.id },
        bookingId: claim.bookingId,
        paymentId,
        amountPaise: order.amountPaise,
        createdAt: now,
        commissionPolicy: resolveEffectiveCommissionPolicy(commissionPolicySnapshot.data())
      });
      transaction.update(quotationRef, {
        paymentStatus: "PAID",
        paidAt: now,
        updatedAt: now
      });
      transaction.create(paymentRef, {
        quotationId,
        bookingId: quotation.bookingId,
        userId,
        providerId: quotation.providerId,
        amount: quotation.grandTotal,
        currency: "INR",
        paymentMethod: "Online",
        gateway: "razorpay",
        status: "PAID",
        categoryId: commission.categoryId,
        serviceCategory: commission.serviceCategory,
        serviceAmount: commission.serviceAmount,
        commissionPercentage: commission.commissionPercentage,
        commissionAmount: commission.commissionAmount,
        providerEarnings: commission.providerEarnings,
        commissionStatus: commission.commissionStatus,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        history: [historyEntry("PAYMENT_VERIFIED", userId, paymentId)],
        createdAt: now,
        updatedAt: now
      });
      transaction.create(commissionRef, commission);
      if (claim.directBookingId) {
        transaction.create(bookingTransactionRef, {
          bookingId: claim.bookingId,
          quotationId,
          userId,
          customerName: booking.customerName,
          providerId: booking.providerId,
          providerName: booking.providerName,
          amount: quotation.grandTotal,
          currency: "INR",
          paymentMethod: "Online",
          gateway: "razorpay",
          status: "PAID",
          categoryId: commission.categoryId,
          serviceCategory: commission.serviceCategory,
          serviceAmount: commission.serviceAmount,
          commissionPercentage: commission.commissionPercentage,
          commissionAmount: commission.commissionAmount,
          providerEarnings: commission.providerEarnings,
          commissionStatus: commission.commissionStatus,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          history: [historyEntry("PAYMENT_VERIFIED", userId, paymentId)],
          createdAt: now,
          updatedAt: now
        });
      }
      transaction.update(orderRef, {
        status: "VERIFIED",
        verificationPaymentId: paymentId,
        verifiedAt: now,
        updatedAt: now
      });
      const customerNotification = trustedNotification({
        userId: quotation.customerId,
        title: "Payment completed",
        message: `Payment for quotation ${quotationId} was verified successfully.`,
        type: "PAYMENT_COMPLETED",
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: userId,
        actionUrl: "/customer/quotations.html",
        now
      });
      const providerNotification = trustedNotification({
        userId: quotation.providerId,
        title: "Payment received",
        message: `Payment of ₹${Number(quotation.grandTotal).toFixed(2)} was received for quotation ${quotationId}.`,
        type: "PAYMENT_RECEIVED",
        relatedId: paymentId,
        relatedType: "PAYMENT",
        actorId: userId,
        actionUrl: "/provider/earnings.html",
        now
      });
      if (notificationPreferenceEnabled(customerSettingsSnapshot.data(), "Customer", "PAYMENT_COMPLETED")) {
        transaction.create(customerNotification.ref, customerNotification.data);
      }
      if (notificationPreferenceEnabled(providerSettingsSnapshot.data(), "Service Provider", "PAYMENT_RECEIVED")) {
        transaction.create(providerNotification.ref, providerNotification.data);
      }
    });
    return { status: "PAID", quotationId };
  } catch (error) {
    console.error("Verified quotation payment could not be written to Firestore:", {
      quotationId,
      paymentId,
      error: errorText(error)
    });
    throw error instanceof ApiError
      ? error
      : new ApiError("unavailable", "Payment was captured, but its quotation record is still being finalized. Retry verification.");
  }
}

export async function refundRazorpayPayment(request) {
  const adminUid = requireUser(request);
  const profile = await db.doc(`users/${adminUid}`).get();
  const role = String(profile.data()?.role || "").trim().toLowerCase();
  if (!profile.exists || !["admin", "administrator"].includes(role)) {
    throw new ApiError("permission-denied", "Only an administrator can issue a refund.");
  }

  const bookingId = requireBookingId(request.body?.bookingId);
  const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "";
  if (reason.length < 5 || reason.length > 600) {
    throw new ApiError("invalid-argument", "Enter a refund reason between 5 and 600 characters.");
  }
  const { client } = getRazorpay();
  const transactionRef = db.doc(`transactions/${bookingId}`);
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const commissionRef = db.doc(`commissions/COM${bookingId}`);
  const initialPaymentSnapshot = await transactionRef.get();
  if (!initialPaymentSnapshot.exists) {
    throw new ApiError("not-found", "A refundable Razorpay payment was not found.");
  }
  const quotationId = initialPaymentSnapshot.data().quotationId;
  const orderRef = quotationId
    ? db.doc(`quotationPaymentOrders/${quotationId}`)
    : db.doc(`paymentOrders/${bookingId}`);
  const quotationPaymentRef = quotationId
    ? db.doc(`quotationPayments/${quotationId}`) : null;
  const quotationRef = quotationId
    ? db.doc(`quotations/${quotationId}`) : null;
  const claim = await db.runTransaction(async transaction => {
    const [paymentSnapshot, bookingSnapshot, orderSnapshot, commissionSnapshot, quotationPaymentSnapshot, quotationSnapshot] = await Promise.all([
      transaction.get(transactionRef),
      transaction.get(bookingRef),
      transaction.get(orderRef),
      transaction.get(commissionRef),
      quotationPaymentRef ? transaction.get(quotationPaymentRef) : Promise.resolve(null),
      quotationRef ? transaction.get(quotationRef) : Promise.resolve(null)
    ]);
    if (!paymentSnapshot.exists || !bookingSnapshot.exists || !orderSnapshot.exists
      || (quotationPaymentRef
        && (!quotationPaymentSnapshot?.exists || !quotationSnapshot?.exists))) {
      throw new ApiError("not-found", "A refundable Razorpay payment was not found.");
    }
    const payment = paymentSnapshot.data();
    const booking = bookingSnapshot.data();
    const order = orderSnapshot.data();
    if (order.status === "REFUNDING") {
      throw new ApiError(
        "aborted",
        "A refund is already processing or awaiting confirmation. Check Razorpay before retrying."
      );
    }
    if (order.status === "REFUND_PENDING" || payment.status === "REFUND_PENDING") {
      throw new ApiError("failed-precondition", "This refund is still pending with Razorpay.");
    }
    if (payment.paymentMethod !== "Online" || payment.gateway !== "razorpay"
      || payment.status !== "PAID" || !payment.razorpayPaymentId
      || booking.paymentStatus !== "PAID" || order.status !== "VERIFIED"
      || (quotationPaymentRef && quotationPaymentSnapshot.data().status !== "PAID")) {
      throw new ApiError("failed-precondition", "Only a verified, unreimbursed Razorpay payment can be refunded.");
    }
    if (commissionSnapshot.exists
      && commissionSnapshot.data().paymentId !== payment.razorpayPaymentId) {
      throw new ApiError("failed-precondition", "The commission record does not match this payment.");
    }
    transaction.update(orderRef, {
      status: "REFUNDING",
      refundReason: reason,
      refundRequestedBy: adminUid,
      updatedAt: FieldValue.serverTimestamp()
    });
    if (commissionSnapshot.exists) {
      transaction.update(commissionRef, {
        paymentStatus: "REFUND_PENDING",
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    if (quotationPaymentRef) {
      transaction.update(quotationPaymentRef, {
        status: "REFUND_PENDING",
        paymentStatus: "REFUND_PENDING",
        updatedAt: FieldValue.serverTimestamp()
      });
      transaction.update(quotationRef, {
        paymentStatus: "REFUND_PENDING",
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    return {
      paymentId: payment.razorpayPaymentId,
      amountPaise: Math.round(Number(payment.amount) * 100),
      payment
    };
  });

  let refund;
  try {
    const gatewayPayment = await client.payments.fetch(claim.paymentId);
    if (gatewayPayment.status !== "captured" || gatewayPayment.amount_refunded > 0) {
      throw new ApiError("failed-precondition", "Razorpay reports this payment is not fully refundable.");
    }
    if (gatewayPayment.amount !== claim.amountPaise || gatewayPayment.currency !== "INR") {
      throw new ApiError("failed-precondition", "Razorpay payment details do not match this transaction.");
    }
    refund = await client.payments.refund(claim.paymentId, {
      amount: claim.amountPaise,
      notes: { bookingId, reason: reason.slice(0, 256) }
    });
  } catch (error) {
    if (error instanceof ApiError || error?.statusCode) {
      await db.runTransaction(async transaction => {
        const [orderSnapshot, commissionSnapshot, quotationPaymentSnapshot, quotationSnapshot] = await Promise.all([
          transaction.get(orderRef),
          transaction.get(commissionRef),
          quotationPaymentRef ? transaction.get(quotationPaymentRef) : Promise.resolve(null),
          quotationRef ? transaction.get(quotationRef) : Promise.resolve(null)
        ]);
        if (orderSnapshot.exists && orderSnapshot.data().status === "REFUNDING") {
          transaction.update(orderRef, {
            status: "VERIFIED",
            updatedAt: FieldValue.serverTimestamp()
          });
        }
        if (commissionSnapshot.exists
          && commissionSnapshot.data().paymentStatus === "REFUND_PENDING") {
          transaction.update(commissionRef, {
            paymentStatus: "PAID",
            updatedAt: FieldValue.serverTimestamp()
          });
        }
        if (quotationPaymentSnapshot?.exists
          && quotationPaymentSnapshot.data().status === "REFUND_PENDING") {
          transaction.update(quotationPaymentRef, {
            status: "PAID",
            paymentStatus: "PAID",
            updatedAt: FieldValue.serverTimestamp()
          });
        }
        if (quotationSnapshot?.exists
          && quotationSnapshot.data().paymentStatus === "REFUND_PENDING") {
          transaction.update(quotationRef, {
            paymentStatus: "PAID",
            updatedAt: FieldValue.serverTimestamp()
          });
        }
      });
    }
    if (error instanceof ApiError) throw error;
    console.error("Razorpay refund request failed:", { bookingId, error: errorText(error) });
    throw new ApiError(
      "unavailable",
      error?.statusCode
        ? "Razorpay did not accept the refund request. No refund was recorded."
        : "The refund request status could not be confirmed. Check the Razorpay Dashboard before retrying."
    );
  }

  const apiStatus = refund.status === "processed" ? "REFUNDED" : "REFUND_PENDING";
  let resultStatus;
  try {
    resultStatus = await db.runTransaction(async transaction => {
      const [paymentSnapshot, bookingSnapshot, orderSnapshot, commissionSnapshot, quotationPaymentSnapshot, quotationSnapshot] = await Promise.all([
        transaction.get(transactionRef),
        transaction.get(bookingRef),
        transaction.get(orderRef),
        transaction.get(commissionRef),
        quotationPaymentRef ? transaction.get(quotationPaymentRef) : Promise.resolve(null),
        quotationRef ? transaction.get(quotationRef) : Promise.resolve(null)
      ]);
      if (!paymentSnapshot.exists || !bookingSnapshot.exists || !orderSnapshot.exists) {
        throw new ApiError("not-found", "Payment records changed while the refund was processing.");
      }
      if (quotationPaymentRef
        && (!quotationPaymentSnapshot?.exists || !quotationSnapshot?.exists)) {
        throw new ApiError("not-found", "Quotation payment records changed while the refund was processing.");
      }
      const currentOrder = orderSnapshot.data();
      const currentPayment = paymentSnapshot.data();
      if (currentOrder.status === "REFUNDED"
        || currentPayment.status === "REFUNDED") return "REFUNDED";
      if (currentOrder.status === "VERIFIED" && currentPayment.status === "PAID") {
        return "REFUND_FAILED";
      }
      if (currentOrder.status !== "REFUNDING") {
        throw new ApiError("aborted", "The refund status changed. Refresh the transaction before continuing.");
      }

      const now = FieldValue.serverTimestamp();
      transaction.update(transactionRef, {
        status: apiStatus,
        refundReference: refund.id,
        refundReason: reason,
        refundAmount: claim.payment.amount,
        refundedAt: now,
        updatedAt: now,
        history: [...(Array.isArray(currentPayment.history) ? currentPayment.history : []),
          historyEntry(apiStatus, adminUid, refund.id, reason)].slice(-25)
      });
      transaction.update(bookingRef, { paymentStatus: apiStatus, updatedAt: now });
      transaction.update(orderRef, {
        status: apiStatus,
        refundId: refund.id,
        refundUpdatedAt: now,
        updatedAt: now
      });
      if (quotationPaymentRef) {
        transaction.update(quotationPaymentRef, {
          status: apiStatus,
          paymentStatus: apiStatus,
          refundedAt: now,
          updatedAt: now
        });
        transaction.update(quotationRef, {
          paymentStatus: apiStatus,
          updatedAt: now
        });
      }
      if (commissionSnapshot.exists) {
        const commission = commissionSnapshot.data();
        const commissionPatch = buildCommissionRefundUpdate(commission, {
          paymentStatus: apiStatus,
          refundAmountPaise: claim.amountPaise,
          serviceAmountPaise: claim.amountPaise,
          refundId: refund.id,
          updatedAt: now
        });
        transaction.update(commissionRef, commissionPatch);
      }
      return apiStatus;
    });
  } catch (error) {
    console.error("Razorpay accepted a refund but Firestore could not finalize its status:", {
      bookingId,
      refundId: refund.id,
      error: errorText(error)
    });
    throw new ApiError(
      "unavailable",
      "Razorpay accepted the refund, but the ledger is still being updated. Check Razorpay before retrying."
    );
  }
  return { status: resultStatus, refundId: refund.id };
}

async function razorpayWebhook(request, response) {
  if (!Buffer.isBuffer(request.rawBody)) {
    response.status(400).send("Webhook body is missing.");
    return;
  }
  const webhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
  if (!webhookSecret) {
    response.status(503).send("Razorpay webhook is not configured.");
    return;
  }
  if (!signatureMatches(
    webhookSecret,
    request.rawBody,
    request.get("x-razorpay-signature")
  )) {
    response.status(401).send("Invalid webhook signature.");
    return;
  }

  if (["order.paid", "payment.captured", "payment.failed"].includes(request.body?.event)) {
    const result = await processRazorpayBookingWebhook({
      db,
      FieldValue,
      body: request.body,
      eventId: request.get("x-razorpay-event-id"),
      rawBody: request.rawBody
    });
    if (result.status === "invalid") {
      response.status(400).send("Payment event is incomplete or invalid.");
      return;
    }
    if (result.status === "unmatched") {
      response.status(503).send("Payment order is not available yet.");
      return;
    }
    response.status(200).send(result.status === "failed"
      ? "Payment failure recorded."
      : result.status === "processed"
        ? "Payment recorded."
        : "Event ignored or already processed.");
    return;
  }

  const event = request.body?.event;
  if (!["refund.processed", "refund.failed"].includes(event)) {
    response.status(200).send("Event ignored.");
    return;
  }
  const refund = request.body?.payload?.refund?.entity;
  const paymentId = refund?.payment_id;
  if (typeof paymentId !== "string" || typeof refund?.id !== "string") {
    response.status(400).send("Refund event is incomplete.");
    return;
  }
  const paymentQuery = await db.collection("transactions")
    .where("razorpayPaymentId", "==", paymentId)
    .limit(1)
    .get();
  if (paymentQuery.empty) {
    response.status(200).send("Payment is not in this ledger.");
    return;
  }
  const transactionDocument = paymentQuery.docs[0];
  const transactionData = transactionDocument.data();
  const bookingId = transactionData.bookingId;
  const quotationId = transactionData.quotationId;
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const orderRef = quotationId
    ? db.doc(`quotationPaymentOrders/${quotationId}`)
    : db.doc(`paymentOrders/${bookingId}`);
  const commissionRef = db.doc(`commissions/COM${bookingId}`);
  const quotationPaymentRef = quotationId
    ? db.doc(`quotationPayments/${quotationId}`) : null;
  const quotationRef = quotationId
    ? db.doc(`quotations/${quotationId}`) : null;
  const paymentAmountPaise = Math.round(Number(transactionData.amount) * 100);
  if (transactionData.gateway !== "razorpay"
    || transactionData.paymentMethod !== "Online"
    || !Number.isSafeInteger(Number(refund.amount))
    || Number(refund.amount) < 1
    || !Number.isSafeInteger(paymentAmountPaise)
    || Number(refund.amount) > paymentAmountPaise) {
    response.status(400).send("Refund does not match an online Razorpay payment.");
    return;
  }
  const processed = event === "refund.processed";
  const fullRefund = Number(refund.amount) === paymentAmountPaise;
  const status = processed ? fullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED" : "PAID";
  await db.runTransaction(async transaction => {
    const [paymentSnapshot, bookingSnapshot, orderSnapshot, commissionSnapshot, quotationPaymentSnapshot, quotationSnapshot] = await Promise.all([
      transaction.get(transactionDocument.ref),
      transaction.get(bookingRef),
      transaction.get(orderRef),
      transaction.get(commissionRef),
      quotationPaymentRef ? transaction.get(quotationPaymentRef) : Promise.resolve(null),
      quotationRef ? transaction.get(quotationRef) : Promise.resolve(null)
    ]);
    if (!paymentSnapshot.exists || !bookingSnapshot.exists || !orderSnapshot.exists
      || (quotationPaymentRef && (!quotationPaymentSnapshot?.exists || !quotationSnapshot?.exists))) return;
    const currentPayment = paymentSnapshot.data();
    const currentOrder = orderSnapshot.data();
    if (["REFUNDED", "PARTIALLY_REFUNDED"].includes(currentOrder.status)
      || ["REFUNDED", "PARTIALLY_REFUNDED"].includes(currentPayment.status)) return;
    if (!processed && !["REFUNDING", "REFUND_PENDING"].includes(currentOrder.status)) return;
    const now = FieldValue.serverTimestamp();
    transaction.update(transactionDocument.ref, {
      status,
      updatedAt: now,
      ...(processed
        ? {
            refundReference: refund.id,
            refundedAt: now,
            refundAmount: Number(refund.amount) / 100
          }
        : {
            refundReference: FieldValue.delete(),
            refundAmount: FieldValue.delete()
          }),
      history: [...(Array.isArray(currentPayment.history) ? currentPayment.history : []),
        historyEntry(processed ? "REFUNDED" : "REFUND_FAILED", "razorpay-webhook", refund.id)].slice(-25)
    });
    transaction.update(bookingRef, { paymentStatus: status, updatedAt: now });
    transaction.update(orderRef, {
      status: processed ? status : "VERIFIED",
      updatedAt: now,
      refundId: refund.id
    });
    if (quotationPaymentRef) {
      transaction.update(quotationPaymentRef, {
        status,
        paymentStatus: status,
        ...(processed ? { refundedAt: now } : {}),
        updatedAt: now
      });
      transaction.update(quotationRef, {
        paymentStatus: status,
        updatedAt: now
      });
    }
    if (commissionSnapshot.exists
      && (!commissionSnapshot.data().paymentId
        || commissionSnapshot.data().paymentId === paymentId)) {
      const commission = commissionSnapshot.data();
      if (processed) {
        transaction.update(commissionRef, buildCommissionRefundUpdate(commission, {
          paymentStatus: status,
          refundAmountPaise: Number(refund.amount),
          serviceAmountPaise: Math.round(Number(transactionData.amount) * 100),
          refundId: refund.id,
          updatedAt: now
        }));
      } else {
        transaction.update(commissionRef, {
          paymentStatus: "PAID",
          refundId: FieldValue.delete(),
          refundAmount: FieldValue.delete(),
          updatedAt: now
        });
      }
    }
  });
  response.status(200).send("Refund status recorded.");
}

async function expireActiveRecords(collectionName) {
  const expired = await db.collection(collectionName)
    .where("status", "==", "ACTIVE")
    .where("expiresAt", "<=", Timestamp.now())
    .limit(400)
    .get();
  if (expired.empty) return 0;
  const batch = db.batch();
  expired.docs.forEach(item => batch.update(item.ref, {
    status: "EXPIRED",
    updatedAt: FieldValue.serverTimestamp()
  }));
  await batch.commit();
  return expired.size;
}

async function expireTimedRecords() {
  const [subscriptions, listings, requests] = await Promise.all([
    expireActiveRecords("subscriptions"),
    expireActiveRecords("featuredListings"),
    expireActiveRecords("featuredRequests")
  ]);
  if (subscriptions || listings || requests) {
    console.info("Expired timed SkillConnect records:", { subscriptions, listings, requests });
  }
}

api.disable("x-powered-by");
api.get("/health", (_request, response) => response.json({ status: "ok" }));
api.post("/api/assistant/ask", authenticate, asyncRoute(async (request, response) => {
  const previousIntent = typeof request.body?.previousIntent === "string"
    ? request.body.previousIntent.slice(0, 64)
    : "";
  response.json(await answerAdminQuestion({
    db,
    userId: requireUser(request),
    question: request.body?.question,
    previousIntent,
    ApiError
  }));
}));
api.post("/api/notifications/create", authenticate, asyncRoute(async (request, response) => {
  response.json(await createActivityNotification(request));
}));
api.get("/api/account-deletion-requests", authenticate, asyncRoute(async (request, response) => {
  response.json(await getAccountDeletionRequest(request));
}));
api.post("/api/account-deletion-requests", authenticate, asyncRoute(async (request, response) => {
  response.json(await submitAccountDeletionRequest(request));
}));
api.get("/api/admin/settings", authenticate, asyncRoute(async (request, response) => {
  response.json(await readAdminSettings(request));
}));
api.put("/api/admin/settings/general", authenticate, asyncRoute(async (request, response) => {
  response.json(await updateAdminGeneralSettings(request));
}));
api.put("/api/admin/settings/commission", authenticate, asyncRoute(async (request, response) => {
  response.json(await updateAdminCommissionSettings(request));
}));
api.get("/api/admin/announcements", authenticate, asyncRoute(async (request, response) => {
  response.json(await listAdminAnnouncements(request));
}));
api.post("/api/admin/announcements", authenticate, asyncRoute(async (request, response) => {
  response.json(await createAdminAnnouncement(request));
}));
api.patch("/api/admin/announcements/:announcementId", authenticate, asyncRoute(async (request, response) => {
  response.json(await updateAdminAnnouncement(request));
}));
api.get("/api/admin/account-deletion-requests", authenticate, asyncRoute(async (request, response) => {
  response.json(await listAccountDeletionRequests(request));
}));
api.patch("/api/admin/account-deletion-requests/:uid", authenticate, asyncRoute(async (request, response) => {
  response.json(await reviewAccountDeletionRequest(request));
}));
api.get("/api/admin/audit-logs", authenticate, asyncRoute(async (request, response) => {
  response.json(await listAdminAuditLogs(request));
}));
api.post("/api/payments/orders", authenticate, asyncRoute(async (request, response) => {
  response.json(await createRazorpayOrder(request));
}));
api.post("/api/featured-requests", authenticate, asyncRoute(async (request, response) => {
  response.json(await createFeaturedRequest(request));
}));
api.post("/api/payments/verify", authenticate, asyncRoute(async (request, response) => {
  response.json(await verifyRazorpayPayment(request));
}));
api.post("/api/payments/quotation-orders", authenticate, asyncRoute(async (request, response) => {
  response.json(await createQuotationPaymentOrder(request));
}));
api.post("/api/payments/quotation-verify", authenticate, asyncRoute(async (request, response) => {
  response.json(await verifyQuotationRazorpayPayment(request));
}));
api.post("/api/payments/module-orders", authenticate, asyncRoute(async (request, response) => {
  response.json(await createModulePaymentOrder(request));
}));
api.post("/api/payments/module-verify", authenticate, asyncRoute(async (request, response) => {
  response.json(await verifyModulePayment(request));
}));
api.post("/api/subscriptions/free", authenticate, asyncRoute(async (request, response) => {
  response.json(await activateFreeSubscription(request));
}));
api.post("/api/payouts/request", authenticate, asyncRoute(async (request, response) => {
  response.json(await requestProviderPayout(request));
}));
api.post("/api/payouts/admin-action", authenticate, asyncRoute(async (request, response) => {
  response.json(await administerProviderPayout(request));
}));
api.post("/api/payments/refunds", authenticate, asyncRoute(async (request, response) => {
  response.json(await refundRazorpayPayment(request));
}));
api.get("/api/customer/profile-image", authenticate, asyncRoute(readCustomerProfileImage));
api.post(
  "/api/customer/profile-image",
  authenticate,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "2mb" }),
  asyncRoute(async (request, response) => {
    response.json(await saveCustomerProfileImage(request));
  })
);
api.get("/api/provider/profile-image", authenticate, asyncRoute(readProviderProfileImage));
api.post(
  "/api/provider/profile-image",
  authenticate,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "2mb" }),
  asyncRoute(async (request, response) => {
    response.json(await saveProviderProfileImage(request));
  })
);
api.post("/api/razorpay/webhook", asyncRoute(razorpayWebhook));
api.use((error, request, response, _next) => {
  const status = error instanceof ApiError
    ? error.status
    : Number.isInteger(error.status) && error.status >= 400 && error.status < 500
      ? error.status
      : 500;
  if (error instanceof ApiError) {
    console.warn("Payment API request rejected:", {
      method: request.method,
      path: request.path,
      code: error.code,
      message: error.message
    });
  } else {
    console.error("Payment API request failed:", {
      method: request.method,
      path: request.path,
      error: errorText(error)
    });
  }
  const message = error instanceof ApiError
    ? error.message
    : status === 413
      ? "The request is too large."
      : "The payment service could not process the request.";
  response.status(status).json({
    error: {
      code: error.code || "internal",
      message
    }
  });
});

if (process.argv[1] && path.resolve(process.argv[1]) === serverFile) {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error("PORT must be a valid TCP port.");
  }
  api.listen(PORT, "0.0.0.0", () => {
    console.info(`SkillConnect payment API listening on port ${PORT}.`);
    console.info("Payment API allowed frontend origins:", [...allowedOrigins]);
    console.info(
      "Razorpay configuration:",
      String(process.env.RAZORPAY_MODE || "test").trim().toLowerCase(),
      process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET ? "credentials loaded" : "credentials missing"
    );
    expireTimedRecords().catch(error => {
      console.error("Could not run the initial subscription and featured expiry sweep:", errorText(error));
    });
    const expiryTimer = setInterval(() => {
      expireTimedRecords().catch(error => {
        console.error("Could not expire subscriptions and featured listings:", errorText(error));
      });
    }, 60 * 60 * 1000);
    expiryTimer.unref();
  });
}

export { api as serverApp };
