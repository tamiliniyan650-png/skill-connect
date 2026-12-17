import { initShell, money, refreshIcons, toast } from "./app.js";
import { requireAuth } from "./guards.js";
import { auth, db } from "./firebase-config.js";
import { getProvider } from "./providers.js";
import { collectModulePayment, requestFeaturedListing } from "./payments.js";
import { displayDate, escapeHtml } from "./admin-ui.js";
import {
  collection, onSnapshot, query, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const session = requireAuth(["Service Provider"]);
const state = { packages: [], requests: [], eligible: false };
const $ = id => document.getElementById(id);

function message(text, isError = false) {
  $("featuredEligibility").textContent = text;
  $("featuredEligibility").classList.toggle("is-error", isError);
}

function requestStatus(request) {
  if (request.status === "ACTIVE"
    && request.expiresAt?.toDate?.().getTime() <= Date.now()) return "EXPIRED";
  if (request.status === "PAYMENT_PENDING") return "APPROVED";
  if (["ACTIVE", "EXPIRED", "REJECTED"].includes(request.status)) return request.status;
  return request.approvalStatus || request.status || "UNKNOWN";
}

function isBlockingRequest(request, packageId) {
  if (request.packageId !== packageId) return false;
  const status = requestStatus(request);
  return ["PENDING", "APPROVED"].includes(status);
}

function renderPackages() {
  $("featuredPackages").innerHTML = state.packages.length
    ? state.packages.map(item => {
      const request = state.requests.find(candidate => isBlockingRequest(candidate, item.id));
      const status = request ? requestStatus(request) : "";
      const awaitingPayment = request && status === "APPROVED"
        && request.paymentStatus !== "PAID";
      const disabled = !state.eligible || Boolean(request && !awaitingPayment);
      const action = awaitingPayment
        ? `<button class="btn btn-primary" type="button" data-pay-request="${escapeHtml(request.id)}" ${state.eligible ? "" : "disabled"}>Pay & activate</button>`
        : request
          ? `<button class="btn btn-outline" type="button" disabled>${escapeHtml(status === "ACTIVE" ? "Listing active" : "Request pending")}</button>`
          : `<button class="btn btn-primary" type="button" data-request-package="${escapeHtml(item.id)}" ${disabled ? "disabled" : ""}>Request Featured Listing</button>`;
      return `<article class="card"><div class="card-body">
        <h3>${escapeHtml(item.name || item.id)}</h3>
        <p class="stat-value">${money(item.price)}</p>
        <p><strong>Duration:</strong> ${Number(item.durationDays)} days</p>
        <p class="muted">${escapeHtml(item.description || "No description provided.")}</p>
        ${action}
      </div></article>`;
    }).join("")
    : '<article class="card"><div class="card-body"><p class="empty-state">No active featured packages are available right now.</p></div></article>';
  refreshIcons();
}

function renderRequests() {
  const rows = state.requests.slice().sort((left, right) =>
    String(right.createdAt?.toDate?.() || "").localeCompare(String(left.createdAt?.toDate?.() || "")));
  $("featuredRequests").innerHTML = rows.length
    ? `<table><thead><tr><th>Package</th><th>Approval status</th><th>Payment status</th><th>Requested</th><th>Expires</th></tr></thead>
      <tbody>${rows.map(request => {
        const status = requestStatus(request);
        const paymentStatus = request.paymentStatus
          || (["ACTIVE", "EXPIRED"].includes(status) ? "PAID" : "UNPAID");
        const badge = status === "ACTIVE" ? "success"
          : ["PENDING", "APPROVED"].includes(status) ? "warning" : "danger";
        return `<tr><td>${escapeHtml(request.packageName || request.packageId || "—")}</td>
          <td><span class="badge badge-${badge}">${escapeHtml(status)}</span>
            ${request.status === "PAYMENT_PENDING" ? '<small class="table-subtext">Payment checkout started</small>' : ""}</td>
          <td>${escapeHtml(paymentStatus)}</td>
          <td>${escapeHtml(displayDate(request.createdAt))}</td>
          <td>${escapeHtml(displayDate(request.expiresAt))}</td></tr>`;
      }).join("")}</tbody></table>`
    : '<p class="empty-state">You have not requested a featured listing yet.</p>';
}

function purchaseIdFor(request) {
  if (request.purchaseId) return request.purchaseId;
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("Secure payment IDs are unavailable in this browser. Use a current browser over HTTPS.");
  }
  return `FLP_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
}

async function submitRequest(button) {
  const featuredPackage = state.packages.find(item => item.id === button.dataset.requestPackage);
  if (!featuredPackage || !state.eligible) return;
  if (state.requests.some(request => isBlockingRequest(request, featuredPackage.id))) {
    renderPackages();
    return;
  }
  const confirmed = window.confirm(
    `Request "${featuredPackage.name}" for ${money(featuredPackage.price)} (${featuredPackage.durationDays} days)? An administrator must approve it before payment.`
  );
  if (!confirmed) return;

  button.disabled = true;
  message("Submitting your featured listing request…");
  try {
    await requestFeaturedListing(featuredPackage.id);
    message("Request submitted. You can pay after an administrator approves it.");
    toast("Featured listing request submitted.", "success");
  } catch (error) {
    console.error("Could not submit featured listing request:", error);
    message(error.message || "Could not submit your request. Please try again.", true);
    toast(error.message || "Could not submit your request.", "error");
    button.disabled = false;
  }
}

async function payForRequest(button) {
  const request = state.requests.find(item => item.id === button.dataset.payRequest);
  if (!request || !["APPROVED", "PAYMENT_PENDING"].includes(request.status)
    || request.paymentStatus === "PAID") return;
  if (!window.confirm(`Pay ${money(request.price)} for "${request.packageName}" and activate the listing after Razorpay verifies payment?`)) return;

  button.disabled = true;
  message("Opening secure Razorpay checkout…");
  try {
    const result = await collectModulePayment({
      type: "FEATURED",
      resourceId: request.id,
      purchaseId: purchaseIdFor(request)
    });
    if (result?.status !== "PAID") {
      throw new Error("Payment has not been verified. No featured listing was activated.");
    }
    message("Payment verified. Your featured listing is active.");
    toast("Payment verified and featured listing activated.", "success");
  } catch (error) {
    console.error("Could not complete featured listing payment:", error);
    message(error.message || "Payment could not be completed. No listing was activated.", true);
    toast(error.message || "Payment could not be completed.", "error");
    button.disabled = false;
  }
}

if (session) {
  initShell("Service Provider");
  try {
    await auth.authStateReady();
    if (!auth.currentUser || auth.currentUser.uid !== session.uid) {
      throw new Error("Your Firebase sign-in could not be verified. Sign in again.");
    }
    const provider = await getProvider(session.uid);
    state.eligible = provider?.approvalStatus === "approved"
      && provider?.verificationStatus === "verified";
    message(state.eligible
      ? "Your provider account is verified. You can request a package or pay for an approved request."
      : "Only administrator-approved, verified providers can request or activate featured listings.", !state.eligible);

    onSnapshot(query(collection(db, "featuredPackages"), where("active", "==", true)), snapshot => {
      state.packages = snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((left, right) => String(left.name || "").localeCompare(String(right.name || "")));
      renderPackages();
    }, error => {
      console.error("Could not load active featured packages:", error);
      message("Featured packages could not be loaded from Firestore. Check your connection and try again.", true);
      $("featuredPackages").innerHTML = '<p class="empty-state">Package loading failed.</p>';
    });

    onSnapshot(query(collection(db, "featuredRequests"), where("providerId", "==", session.uid)), snapshot => {
      state.requests = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      renderRequests();
      renderPackages();
    }, error => {
      console.error("Could not load your featured listing requests:", error);
      $("featuredRequests").innerHTML = '<p class="empty-state">Your request status could not be loaded from Firestore.</p>';
    });

    $("featuredPackages").addEventListener("click", event => {
      const requestButton = event.target.closest("[data-request-package]");
      if (requestButton) submitRequest(requestButton);
      const paymentButton = event.target.closest("[data-pay-request]");
      if (paymentButton) payForRequest(paymentButton);
    });
  } catch (error) {
    console.error("Could not initialize featured listing requests:", error);
    message(error.message || "Featured listing requests could not be initialized.", true);
    $("featuredPackages").innerHTML = '<p class="empty-state">Featured listing requests are unavailable.</p>';
  }
}
