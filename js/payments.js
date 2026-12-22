import { auth } from "./firebase-config.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";
let checkoutScript;

function paymentApiConnectionError(baseUrl, path, error) {
  console.error("Could not reach the payment API:", {
    endpoint: path,
    apiBaseUrl: baseUrl,
    error
  });
  const networkMessage = error instanceof Error && error.message.trim()
    ? error.message
    : "Unknown network error";
  const origin = typeof window !== "undefined" ? window.location.origin : "this website";
  return new Error(
    `Could not connect to the payment API at ${baseUrl}: ${networkMessage}. Verify the backend is running and allow ${origin} in FRONTEND_ORIGINS.`
  );
}

async function warmPaymentApi(baseUrl) {
  let response;
  try {
    response = await fetch(`${baseUrl}/health`);
  } catch (error) {
    throw paymentApiConnectionError(baseUrl, "/health", error);
  }
  if (!response.ok) {
    throw new Error(`The payment backend is unavailable (${response.status}). Please try again shortly.`);
  }
}

async function paymentApi(path, body, { warmUp = false } = {}) {
  const baseUrl = String(PAYMENT_API_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("The payment API URL is not configured. Choose Cash on Delivery or contact support.");
  }
  if (!auth?.currentUser) {
    throw new Error("Sign in again before starting payment.");
  }

  if (warmUp) await warmPaymentApi(baseUrl);

  const token = await auth.currentUser.getIdToken();
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw paymentApiConnectionError(baseUrl, path, error);
  }

  let result;
  let responseText;
  try {
    responseText = await response.text();
    result = responseText ? JSON.parse(responseText) : null;
  } catch (error) {
    console.error("The payment API returned an unreadable response:", {
      endpoint: path,
      status: response.status,
      responseText,
      error
    });
    throw new Error(`The payment server returned an invalid response (${response.status}).`);
  }
  if (!response.ok) {
    const code = result?.error?.code;
    const message = result?.error?.message;
    console.error("The payment API returned an error:", {
      endpoint: path,
      status: response.status,
      statusText: response.statusText,
      error: result?.error || responseText
    });
    const isModulePayment = path.includes("/module-");
    if (code === "failed-precondition" && /online payments are not configured/i.test(message || "")) {
      throw new Error(isModulePayment
        ? "Razorpay is not configured. No payment or activation was recorded; retry later or contact support."
        : "Your booking is saved as awaiting payment, but Razorpay is not configured. Retry later, or cancel it in My Bookings and choose Cash on Delivery.");
    }
    if (code === "not-found" && /payment/i.test(message || "")) {
      throw new Error(isModulePayment
        ? "The payment service is unavailable. No payment or activation was recorded; retry later or contact support."
        : "Your booking is saved as awaiting payment, but the payment server is unavailable. Retry later, or cancel it in My Bookings and choose Cash on Delivery.");
    }
    throw new Error(message || responseText?.trim().slice(0, 300)
      || `The payment server returned an error (${response.status}${response.statusText
        ? ` ${response.statusText}` : ""}).`);
  }
  if (!result || typeof result !== "object") {
    console.error("The payment API returned an invalid response:", {
      endpoint: path,
      status: response.status,
      responseText
    });
    throw new Error(`The payment server returned an invalid response (${response.status}).`);
  }
  return result;
}

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (checkoutScript) return checkoutScript;

  checkoutScript = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => window.Razorpay
      ? resolve()
      : reject(new Error("Razorpay Checkout did not initialize. Please try again."));
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded. Check your connection and try again."));
    document.head.append(script);
  }).catch(error => {
    checkoutScript = null;
    throw error;
  });
  return checkoutScript;
}

export async function collectOnlinePayment(booking) {
  if (!booking?.id) throw new Error("A valid booking is required for online payment.");
  const order = await paymentApi("/api/payments/orders", { bookingId: booking.id });
  if (!order?.keyId || !order?.orderId || !Number.isSafeInteger(order.amount)
    || order.currency !== "INR") {
    throw new Error("The payment service returned an invalid order. Please contact support.");
  }

  return openCheckout({
    order,
    description: `Booking ${booking.id}`,
    validStatuses: ["PAID", "PAID_CANCELLED"],
    cancelledMessage: "Checkout was closed. Your booking is still awaiting payment; retry from My Bookings.",
    verify: response => paymentApi("/api/payments/verify", {
      bookingId: booking.id,
      razorpay_order_id: response.razorpay_order_id,
      razorpay_payment_id: response.razorpay_payment_id,
      razorpay_signature: response.razorpay_signature
    })
  });
}

export async function collectQuotationOnlinePayment(quotation) {
  if (!quotation?.id) throw new Error("A valid quotation is required for online payment.");
  const order = await paymentApi("/api/payments/quotation-orders", {
    quotationId: quotation.id
  });
  if (!order?.keyId || !order?.orderId || !Number.isSafeInteger(order.amount)
    || order.currency !== "INR") {
    throw new Error("The payment service returned an invalid quotation order. Please contact support.");
  }

  return openCheckout({
    order,
    description: `Quotation ${quotation.id}`,
    validStatuses: ["PAID"],
    cancelledMessage: "Checkout was closed. This accepted quotation is still awaiting payment; retry from My Quotations.",
    verify: response => paymentApi("/api/payments/quotation-verify", {
      quotationId: quotation.id,
      razorpay_order_id: response.razorpay_order_id,
      razorpay_payment_id: response.razorpay_payment_id,
      razorpay_signature: response.razorpay_signature
    })
  });
}

export async function collectModulePayment({ type, resourceId, purchaseId }) {
  if (!["SUBSCRIPTION", "FEATURED"].includes(type)
    || !resourceId || !purchaseId) {
    throw new Error("A valid subscription or featured-listing purchase is required.");
  }
  const order = await paymentApi("/api/payments/module-orders", {
    type,
    resourceId,
    purchaseId
  });
  if (!order?.keyId || !order?.orderId || !Number.isSafeInteger(order.amount)
    || order.currency !== "INR") {
    throw new Error("The payment service returned an invalid order. Please contact support.");
  }

  return openCheckout({
    order,
    description: `${type === "SUBSCRIPTION" ? "Subscription" : "Featured listing"} ${resourceId}`,
    validStatuses: ["PAID"],
    cancelledMessage: "Checkout was closed. No activation was recorded; retry from this page.",
    verify: response => paymentApi("/api/payments/module-verify", {
      purchaseId,
      razorpay_order_id: response.razorpay_order_id,
      razorpay_payment_id: response.razorpay_payment_id,
      razorpay_signature: response.razorpay_signature
    })
  });
}

export async function requestFeaturedListing(packageId) {
  if (!packageId) throw new Error("Choose an available featured package.");
  return paymentApi("/api/featured-requests", { packageId });
}

export async function activateFreeSubscription(planId) {
  if (!planId) throw new Error("Choose an available free subscription plan.");
  return paymentApi("/api/subscriptions/free", { planId });
}

export async function createPayoutRequest(requestId) {
  return paymentApi("/api/payouts/request", { requestId });
}

export async function updateProviderPayout(payoutId, action, paymentDetails = {}) {
  return paymentApi(
    "/api/payouts/admin-action",
    { payoutId, action, ...paymentDetails },
    { warmUp: true }
  );
}

async function openCheckout({ order, description, validStatuses, cancelledMessage, verify }) {
  await loadRazorpayCheckout();
  return new Promise((resolve, reject) => {
    let finished = false;
    let verifying = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      callback(value);
    };
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: "SkillConnect",
      description,
      handler: async response => {
        verifying = true;
        try {
          const result = await verify(response);
          if (!validStatuses.includes(result?.status)) {
            throw new Error("Razorpay could not verify this payment. No paid status or activation was recorded.");
          }
          finish(resolve, result);
        } catch (error) {
          finish(reject, error);
        }
      },
      modal: {
        ondismiss: () => {
          if (!verifying) {
            finish(reject, new Error(cancelledMessage));
          }
        }
      },
      theme: { color: "#2563EB" }
    });

    checkout.on("payment.failed", response => {
      const description = response?.error?.description;
      finish(
        reject,
        new Error(description
          ? `Payment failed: ${description}`
          : "Razorpay could not complete the payment. Your booking is still awaiting payment.")
      );
    });
    checkout.open();
  });
}

export async function refundOnlinePayment(bookingId, reason) {
  return paymentApi("/api/payments/refunds", { bookingId, reason }, { warmUp: true });
}
