import { initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import { refundOnlinePayment } from "./payments.js";
import {
  arrayUnion, collection, doc, onSnapshot, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { displayDate, errorMessage, escapeHtml, paginate, renderPager } from "./admin-ui.js";

const PAGE_SIZE = 10;
const state = { transactions: [], bookings: [], page: 1, selectedId: null };
const $ = id => document.getElementById(id);

function report(error, action) {
  console.error(`Could not ${action}:`, error);
  const message = errorMessage(error, action);
  $("transactionMessage").textContent = message;
  $("transactionMessage").classList.add("is-error");
  toast(message, "error");
}

function badge(status) {
  const value = String(status || "UNKNOWN");
  const className = ["PAID", "REFUNDED"].includes(value) ? "success"
    : ["PENDING_COLLECTION", "SIMULATED", "REFUND_PENDING", "PARTIALLY_REFUNDED"].includes(value) ? "warning" : "danger";
  return `<span class="badge badge-${className}">${escapeHtml(value.replaceAll("_", " "))}</span>`;
}

function filteredTransactions() {
  const search = $("transactionSearch").value.trim().toLowerCase();
  const status = $("transactionStatus").value;
  const method = $("transactionMethod").value;
  return state.transactions.filter(transaction => {
    const searchable = `${transaction.id} ${transaction.bookingId || ""} ${transaction.customerName || ""} ${transaction.providerName || ""} ${transaction.userId || ""} ${transaction.providerId || ""} ${transaction.refundReference || ""}`.toLowerCase();
    return (!search || searchable.includes(search))
      && (!status || transaction.status === status)
      && (!method || transaction.paymentMethod === method);
  }).sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "").localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
}

function render() {
  const result = paginate(filteredTransactions(), state.page, PAGE_SIZE);
  state.page = result.page;
  $("transactionTable").innerHTML = result.items.length ? `
    <table><thead><tr><th>Transaction</th><th>Booking</th><th>Customer / provider</th><th>Method</th><th>Amount</th><th>Status</th><th>Details</th></tr></thead>
    <tbody>${result.items.map(transaction => `<tr>
      <td><strong>${escapeHtml(transaction.id)}</strong><small class="table-subtext">${escapeHtml(displayDate(transaction.createdAt))}</small></td>
      <td>${escapeHtml(transaction.bookingId || "—")}</td>
      <td>${escapeHtml(transaction.customerName || transaction.userId || "—")}<small class="table-subtext">${escapeHtml(transaction.providerName || transaction.providerId || "")}</small></td>
      <td>${escapeHtml(transaction.paymentMethod || "—")}<small class="table-subtext">${escapeHtml(transaction.gateway || "")}</small></td>
      <td>${money(transaction.amount)}</td><td>${badge(transaction.status)}</td>
      <td><button class="btn btn-sm btn-outline" type="button" data-open-transaction="${escapeHtml(transaction.id)}">Details</button></td>
    </tr>`).join("")}    </tbody></table>` : '<div class="empty-state">No Firestore transactions match these filters. Cash ledgers appear when bookings are created; online ledgers appear after Razorpay verification.</div>';
  renderPager($("transactionPager"), result.page, result.pageCount, page => { state.page = page; render(); });
}

function historyList(history) {
  if (!Array.isArray(history) || !history.length) return '<p class="muted">No transaction history recorded.</p>';
  return `<ol class="history-list">${history.slice().reverse().map(entry => `
    <li><strong>${escapeHtml(String(entry.action || "UPDATE").replaceAll("_", " "))}</strong>
      <small>${escapeHtml(displayDate(entry.at))} · ${escapeHtml(entry.by || "—")}</small>
      ${entry.reference ? `<small>Reference: ${escapeHtml(entry.reference)}</small>` : ""}
      ${entry.reason ? `<small>Reason: ${escapeHtml(entry.reason)}</small>` : ""}
    </li>`).join("")}</ol>`;
}

function openTransaction(transaction) {
  state.selectedId = transaction.id;
  const booking = state.bookings.find(item => item.id === transaction.bookingId);
  $("transactionDetails").innerHTML = `
    <div class="detail-grid">
      <div class="detail-item"><strong>Transaction ID</strong><span>${escapeHtml(transaction.id)}</span></div>
      <div class="detail-item"><strong>Booking ID</strong><span>${escapeHtml(transaction.bookingId || "—")}</span></div>
      <div class="detail-item"><strong>Payment status</strong><span>${badge(transaction.status)}</span></div>
      <div class="detail-item"><strong>Amount / currency</strong><span>${money(transaction.amount)} ${escapeHtml(transaction.currency || "INR")}</span></div>
      <div class="detail-item"><strong>Payment method</strong><span>${escapeHtml(transaction.paymentMethod || "—")}</span></div>
      <div class="detail-item"><strong>Gateway</strong><span>${escapeHtml(transaction.gateway || "—")}</span></div>
      <div class="detail-item"><strong>Customer</strong><span>${escapeHtml(transaction.customerName || transaction.userId || "—")}</span></div>
      <div class="detail-item"><strong>Provider</strong><span>${escapeHtml(transaction.providerName || transaction.providerId || "—")}</span></div>
      <div class="detail-item"><strong>Booking status</strong><span>${escapeHtml(booking?.status || "Booking record unavailable")}</span></div>
      <div class="detail-item"><strong>Created</strong><span>${escapeHtml(displayDate(transaction.createdAt))}</span></div>
      ${transaction.refundReference ? `<div class="detail-item"><strong>Razorpay refund ID</strong><span>${escapeHtml(transaction.refundReference)}</span></div>` : ""}
      ${transaction.refundReason ? `<div class="detail-item"><strong>Refund reason</strong><span>${escapeHtml(transaction.refundReason)}</span></div>` : ""}
    </div>
    <h3>Transaction history</h3>${historyList(transaction.history)}`;
  const actions = $("transactionActions");
  actions.innerHTML = "";
  if (transaction.status === "PENDING_COLLECTION" && transaction.paymentMethod === "Cash"
    && booking && !["CANCELLED", "REJECTED"].includes(booking.status)) {
    const markPaid = document.createElement("button");
    markPaid.type = "button";
    markPaid.className = "btn btn-primary";
    markPaid.textContent = "Record cash collected";
    markPaid.onclick = () => recordCash(transaction);
    actions.append(markPaid);
  }
  if (transaction.status === "PAID"
    && transaction.paymentMethod === "Online"
    && transaction.gateway === "razorpay") {
    const refund = document.createElement("button");
    refund.type = "button";
    refund.className = "btn btn-outline";
    refund.textContent = "Issue full Razorpay refund";
    refund.onclick = () => {
      $("refundForm").reset();
      $("refundFormError").textContent = "";
      $("refundDialog").showModal();
    };
    actions.append(refund);
  }
  if (!$("transactionDialog").open) $("transactionDialog").showModal();
}

async function recordCash(transaction) {
  if (!window.confirm(`Record ${money(transaction.amount)} as cash collected? This only updates SkillConnect's ledger.`)) return;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "transactions", transaction.id), {
      status: "PAID",
      updatedAt: serverTimestamp(),
      history: arrayUnion({ action: "CASH_COLLECTION_RECORDED", by: state.adminUid, at: new Date().toISOString() })
    });
    if (transaction.quotationId) {
      batch.update(doc(db, "bookings", transaction.bookingId), {
        paymentStatus: "PAID",
        updatedAt: serverTimestamp()
      });
      batch.update(doc(db, "quotations", transaction.quotationId), {
        paymentStatus: "PAID",
        paidAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    await batch.commit();
    $("transactionDialog").close();
    $("transactionMessage").textContent = "Cash collection recorded in the ledger.";
    $("transactionMessage").classList.remove("is-error");
    toast("Cash collection recorded in the ledger.", "success");
  } catch (error) { report(error, "record cash collection"); }
}

const session = await requireAdmin();
if (session) {
  state.adminUid = session.uid;
  initShell("Administrator");
  if (!db) {
    $("transactionMessage").textContent = "Firebase is not configured; transactions require Firestore.";
    $("transactionMessage").classList.add("is-error");
  } else {
    for (const id of ["transactionSearch", "transactionStatus", "transactionMethod"]) {
      $(id).addEventListener(id === "transactionSearch" ? "input" : "change", () => { state.page = 1; render(); });
    }
    $("transactionTable").onclick = event => {
      const button = event.target.closest("[data-open-transaction]");
      if (!button) return;
      const item = state.transactions.find(transaction => transaction.id === button.dataset.openTransaction);
      if (item) openTransaction(item);
    };
    $("refundForm").onsubmit = async event => {
      event.preventDefault();
      const transaction = state.transactions.find(item => item.id === state.selectedId);
      if (!transaction || transaction.status !== "PAID"
        || transaction.paymentMethod !== "Online" || transaction.gateway !== "razorpay") {
        $("refundFormError").textContent = "Only verified Razorpay payments can be refunded here.";
        return;
      }
      const reason = $("refundReason").value.trim();
      if (reason.length < 5) {
        $("refundFormError").textContent = "Enter a reason of at least 5 characters.";
        return;
      }
      if (!window.confirm(`Issue a full Razorpay refund of ${money(transaction.amount)}?`)) return;
      try {
        const result = await refundOnlinePayment(transaction.bookingId, reason);
        $("refundDialog").close();
        $("transactionDialog").close();
        const message = result.status === "REFUNDED"
          ? "Razorpay processed the full refund."
          : result.status === "REFUND_FAILED"
            ? "Razorpay did not process the refund. The transaction remains paid."
            : "Razorpay accepted the refund request. The transaction will update when the refund completes.";
        $("transactionMessage").textContent = message;
        $("transactionMessage").classList.toggle("is-error", result.status === "REFUND_FAILED");
        toast(message, result.status === "REFUND_FAILED" ? "error" : "success");
      } catch (error) {
        $("refundFormError").textContent = errorMessage(error, "issue Razorpay refund");
        report(error, "issue Razorpay refund");
      }
    };
    document.querySelectorAll("[data-close-dialog]").forEach(button => button.onclick = () => $("transactionDialog").close());
    document.querySelectorAll("[data-close-refund]").forEach(button => button.onclick = () => $("refundDialog").close());

    onSnapshot(collection(db, "transactions"), snapshot => {
      state.transactions = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      $("transactionMessage").textContent = `${state.transactions.length} transaction${state.transactions.length === 1 ? "" : "s"} loaded from Firestore.`;
      $("transactionMessage").classList.remove("is-error");
      render();
    }, error => report(error, "load transactions"));
    onSnapshot(collection(db, "bookings"), snapshot => {
      state.bookings = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
    }, error => report(error, "load related bookings"));
  }
}
