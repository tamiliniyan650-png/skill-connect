import { initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import {
  collection, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { displayDate, errorMessage, escapeHtml, paginate, renderPager } from "./admin-ui.js";
import { updateProviderPayout } from "./payments.js";

const isPayoutPage = location.pathname.toLowerCase().endsWith("/payouts.html");
const PAGE_SIZE = 10;
const state = { commissions: [], payouts: [], providers: [], page: 1 };
const $ = id => document.getElementById(id);

function report(error, action) {
  console.error(`Could not ${action}:`, error);
  const message = errorMessage(error, action);
  $("financeMessage").textContent = message;
  $("financeMessage").classList.add("is-error");
  toast(message, "error");
}

function statusBadge(status) {
  const value = String(status || "UNKNOWN");
  const kind = ["EARNED", "PAID", "APPROVED"].includes(value) ? "success"
    : ["PENDING", "REQUESTED", "PROCESSING"].includes(value) ? "warning" : "danger";
  return `<span class="badge badge-${kind}">${escapeHtml(value)}</span>`;
}

function canPayCommission(item) {
  if (["REFUND_PENDING", "REFUNDED"].includes(item.paymentStatus)
    || item.commissionStatus === "REFUNDED" || item.status === "REFUNDED") return false;
  if (item.commissionStatus === "EARNED") {
    return ["PAID", "PARTIALLY_REFUNDED"].includes(item.paymentStatus);
  }
  if (item.commissionStatus === "PENDING" && item.paymentStatus === "PAID") return true;
  return !item.commissionStatus && item.status === "PENDING" && item.paymentStatus === "PAID";
}

function commissionStatus(item) {
  if (item.commissionStatus === "PENDING" && item.paymentStatus === "PAID") return "EARNED";
  return item.commissionStatus || item.status;
}

function payableProviderEarnings(item) {
  return Math.max(0, Math.round((
    Number(item.providerEarnings ?? item.providerAmount ?? 0)
    - Number(item.providerEarningsReversal || 0)
  ) * 100) / 100);
}

function renderCommissions() {
  const search = $("commissionSearch").value.trim().toLowerCase();
  const status = $("commissionStatus").value;
  const category = $("commissionCategory").value;
  const from = $("commissionFrom").value;
  const to = $("commissionTo").value;
  const rows = state.commissions.filter(item =>
    (!search || `${item.bookingId || ""} ${item.customerName || ""} ${item.customerId || ""} ${item.providerName || ""} ${item.providerId || ""} ${item.payoutId || ""}`.toLowerCase().includes(search))
    && (!status || commissionStatus(item) === status)
    && (!category || (item.serviceCategory || "") === category)
    && (!from || dateValue(item.createdAt) >= from)
    && (!to || dateValue(item.createdAt) <= to)
  ).sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "")
    .localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
  const result = paginate(rows, state.page, PAGE_SIZE);
  state.page = result.page;
  $("commissionTable").innerHTML = result.items.length ? `
    <table><thead><tr><th>Booking ID</th><th>Customer</th><th>Provider</th><th>Service category</th><th>Payment amount</th><th>Commission %</th><th>Commission amount</th><th>Provider earnings</th><th>Payment status</th><th>Commission status</th><th>Payment date</th></tr></thead>
    <tbody>${result.items.map(item => `<tr><td>${escapeHtml(item.bookingId || "—")}</td>
      <td>${escapeHtml(item.customerName || item.customerId || "—")}</td>
      <td>${escapeHtml(item.providerName || item.providerId || "—")}</td>
      <td>${escapeHtml(item.serviceCategory || "—")}</td>
      <td>${money(item.serviceAmount ?? Number(item.amount || 0) + Number(item.providerAmount || 0))}</td>
      <td>${Number.isFinite(Number(item.commissionPercentage ?? item.commissionRate)) ? `${escapeHtml(item.commissionPercentage ?? item.commissionRate)}%` : "—"}</td>
      <td>${money(Math.max(0, Number(item.commissionAmount ?? item.amount ?? 0)
        - Number(item.commissionReversalAmount || 0)))}</td>
      <td>${money(payableProviderEarnings(item))}${item.providerRecoveryRequired
        ? `<small class="table-subtext">Provider recovery required: ${money(item.providerRecoveryAmount)}</small>` : ""}</td>
      <td>${statusBadge(item.paymentStatus || "PAID")}</td>
      <td>${statusBadge(commissionStatus(item))}</td>
      <td>${escapeHtml(displayDate(item.createdAt))}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">No commission records match these filters.</div>';
  renderPager($("commissionPager"), result.page, result.pageCount, page => {
    state.page = page;
    renderCommissions();
  });
}

function dateValue(value) {
  const date = value?.toDate ? value.toDate() : new Date(value || 0);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function renderPayouts() {
  const search = $("payoutSearch").value.trim().toLowerCase();
  const reservedIds = new Set(state.payouts
    .filter(item => ["REQUESTED", "APPROVED", "PROCESSING"].includes(item.status))
    .flatMap(item => Array.isArray(item.commissionIds) ? item.commissionIds : []));
  const providerIds = [...new Set(state.commissions
    .filter(item => canPayCommission(item) && payableProviderEarnings(item) > 0 && !reservedIds.has(item.id))
    .map(item => item.providerId).filter(Boolean))].sort();
  const providerInfo = providerId => {
    const profile = state.providers.find(item => item.id === providerId) || {};
    const commission = state.commissions.find(item => item.providerId === providerId) || {};
    const name = profile.business || profile.name || commission.providerName || providerId;
    const details = [profile.phone, profile.city].filter(Boolean).join(" · ");
    return { name, details, search: `${providerId} ${name} ${profile.phone || ""} ${profile.city || ""}`.toLowerCase() };
  };
  const matchesProvider = providerId => !search || providerInfo(providerId).search.includes(search);
  const visibleProviderIds = providerIds.filter(matchesProvider);
  $("payoutTable").innerHTML = visibleProviderIds.length ? `
    <table><thead><tr><th>Provider</th><th>Contact</th><th>Available payable</th><th>Commission count</th></tr></thead>
    <tbody>${visibleProviderIds.map(providerId => {
      const pending = state.commissions.filter(item =>
        item.providerId === providerId && canPayCommission(item)
          && payableProviderEarnings(item) > 0 && !reservedIds.has(item.id));
      const total = pending.reduce((sum, item) => sum + payableProviderEarnings(item), 0);
      const info = providerInfo(providerId);
      return `<tr><td>${escapeHtml(info.name)}<small class="table-subtext">${escapeHtml(providerId)}</small></td>
        <td>${escapeHtml(info.details || "—")}</td><td>${money(total)}</td><td>${pending.length}</td></tr>`;
    }).join("")}</tbody></table>` : providerIds.length
      ? '<div class="empty-state">No payable provider balances match this search.</div>'
      : '<div class="empty-state">No provider payable balances found.</div>';

  const requests = state.payouts.filter(item =>
    ["REQUESTED", "APPROVED", "PROCESSING"].includes(item.status))
    .filter(item => {
      const info = providerInfo(item.providerId);
      return !search || `${info.search} ${item.providerName || ""}`.toLowerCase().includes(search);
    }).sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "")
      .localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
  $("payoutRequests").innerHTML = requests.length ? `
    <table><thead><tr><th>Provider</th><th>Amount</th><th>Requested destination</th><th>Requested</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${requests.map(item => {
      const details = item.paymentMethod === "UPI"
        ? `UPI: ${escapeHtml(item.paymentDetails?.upiId || "—")}`
        : `${escapeHtml(item.paymentDetails?.accountName || "—")} · ending ${escapeHtml(String(item.paymentDetails?.accountNumber || "").slice(-4) || "—")} · ${escapeHtml(item.paymentDetails?.ifsc || "—")}`;
      const info = providerInfo(item.providerId);
      const actions = item.status === "REQUESTED"
        ? `<button class="btn btn-sm btn-outline" type="button" data-payout-action="APPROVED" data-payout-id="${escapeHtml(item.id)}">Approve</button>
           <button class="btn btn-sm btn-danger" type="button" data-payout-action="REJECTED" data-payout-id="${escapeHtml(item.id)}">Reject</button>`
        : item.status === "APPROVED"
          ? `<button class="btn btn-sm btn-primary" type="button" data-payout-action="PROCESSING" data-payout-id="${escapeHtml(item.id)}">Start processing</button>
             <button class="btn btn-sm btn-danger" type="button" data-payout-action="REJECTED" data-payout-id="${escapeHtml(item.id)}">Reject</button>`
          : `<button class="btn btn-sm btn-primary" type="button" data-payout-action="PAID" data-payout-id="${escapeHtml(item.id)}">Record external payout</button>
             <button class="btn btn-sm btn-danger" type="button" data-payout-action="REJECTED" data-payout-id="${escapeHtml(item.id)}">Reject</button>`;
      return `<tr><td>${escapeHtml(info.name)}<small class="table-subtext">${escapeHtml(item.providerId)}${info.details ? ` · ${escapeHtml(info.details)}` : ""}</small></td>
        <td>${money(item.amount ?? item.totalAmount)}</td><td>${details}</td><td>${escapeHtml(displayDate(item.createdAt))}</td>
        <td>${statusBadge(item.status)}</td><td class="action-cell">${actions}</td></tr>`;
    }).join("")}</tbody></table>`
    : '<div class="empty-state">No payout requests need review.</div>';

  $("payoutHistory").innerHTML = state.payouts.length ? `
    <table><thead><tr><th>Payout ID</th><th>Provider</th><th>Amount</th><th>Method</th><th>Transaction reference</th><th>Status</th><th>Payout date</th><th>Admin</th></tr></thead>
    <tbody>${state.payouts.slice().sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "")
      .localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || ""))).map(item => {
      const info = providerInfo(item.providerId);
      return `<tr><td>${escapeHtml(item.id)}</td>
        <td>${escapeHtml(info.name)}<small class="table-subtext">${escapeHtml(item.providerId)}</small></td>
        <td>${money(item.amount ?? item.totalAmount)}</td><td>${escapeHtml(item.paymentMethod || "—")}</td>
        <td>${escapeHtml(item.transactionReference || "—")}</td><td>${statusBadge(item.status)}</td>
        <td>${escapeHtml(displayDate(item.payoutDate || item.paidAt || item.createdAt))}</td>
        <td>${escapeHtml(item.adminId || item.paidBy || "—")}</td></tr>`;
    }).join("")}</tbody></table>`
    : '<div class="empty-state">No payout records yet.</div>';
}

function openPayoutRecordDialog(payout) {
  const dialog = $("payoutRecordDialog");
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  $("payoutRecordId").value = payout.id;
  $("payoutRecordAmount").value = Number(payout.amount ?? payout.totalAmount).toFixed(2);
  const requestedMethod = payout.paymentMethod === "BANK" ? "BANK" : "UPI";
  $("payoutRecordMethod").value = requestedMethod;
  for (const option of $("payoutRecordMethod").options) {
    option.disabled = option.value !== requestedMethod;
  }
  $("payoutTransactionReference").value = "";
  $("payoutDate").value = today;
  const destination = payout.paymentMethod === "BANK"
    ? `${payout.paymentDetails?.accountName || ""} · ending ${String(payout.paymentDetails?.accountNumber || "").slice(-4) || "—"} · ${payout.paymentDetails?.ifsc || ""}`
    : payout.paymentDetails?.upiId || "";
  $("payoutRecipientDetails").textContent = `${payout.providerName || payout.providerId} · ${payout.providerId} · ${destination}`;
  $("payoutRecordError").textContent = "";
  dialog.showModal();
}

async function handlePayoutAction(button) {
  const payout = state.payouts.find(item => item.id === button.dataset.payoutId);
  const action = button.dataset.payoutAction;
  if (!payout || !["APPROVED", "REJECTED", "PROCESSING", "PAID"].includes(action)) return;
  if (action === "PAID") {
    openPayoutRecordDialog(payout);
    return;
  }
  button.disabled = true;
  try {
    const result = await updateProviderPayout(payout.id, action);
    $("financeMessage").textContent = `${action === "PROCESSING"
      ? "Payout marked as processing. Confirm the external transfer before recording it as paid."
      : `Payout request ${action.toLowerCase()}.`}${result.notificationWarning ? ` ${result.notificationWarning}` : ""}`;
    $("financeMessage").classList.toggle("is-error", Boolean(result.notificationWarning));
    toast($("financeMessage").textContent, result.notificationWarning ? "error" : "success");
  } catch (error) {
    report(error, "process payout request");
  } finally {
    button.disabled = false;
  }
}

async function recordPayout(event) {
  event.preventDefault();
  const button = $("submitPayoutRecord");
  button.disabled = true;
  $("payoutRecordError").textContent = "";
  try {
    const payoutId = $("payoutRecordId").value;
    const result = await updateProviderPayout(payoutId, "PAID", {
      amount: Number($("payoutRecordAmount").value),
      paymentMethod: $("payoutRecordMethod").value,
      transactionReference: $("payoutTransactionReference").value.trim(),
      payoutDate: $("payoutDate").value
    });
    $("payoutRecordDialog").close();
    $("financeMessage").textContent = `Payout recorded as paid. No funds were transferred by SkillConnect.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}`;
    $("financeMessage").classList.toggle("is-error", Boolean(result.notificationWarning));
    toast($("financeMessage").textContent, result.notificationWarning ? "error" : "success");
  } catch (error) {
    console.error("Could not record provider payout:", error);
    $("payoutRecordError").textContent = errorMessage(error, "record payout");
  } finally {
    button.disabled = false;
  }
}

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  if (!db) {
    $("financeMessage").textContent = "Firebase is not configured; finance records require Firestore.";
    $("financeMessage").classList.add("is-error");
  } else {
    if (isPayoutPage) {
      $("payoutSearch").oninput = renderPayouts;
      $("payoutRequests").onclick = event => {
        const button = event.target.closest("[data-payout-action]");
        if (button) handlePayoutAction(button);
      };
      $("payoutRecordForm").addEventListener("submit", recordPayout);
      $("closePayoutDialog").addEventListener("click", () => $("payoutRecordDialog").close());
      $("cancelPayoutRecord").addEventListener("click", () => $("payoutRecordDialog").close());
      onSnapshot(collection(db, "providers"), snapshot => {
        state.providers = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        renderPayouts();
      }, error => report(error, "load provider details"));
    } else {
      for (const id of ["commissionSearch", "commissionStatus", "commissionCategory", "commissionFrom", "commissionTo"]) {
        $(id).addEventListener(id === "commissionSearch" ? "input" : "change", () => {
          state.page = 1;
          renderCommissions();
        });
      }
    }

    onSnapshot(collection(db, "commissions"), snapshot => {
      state.commissions = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      if (!isPayoutPage) {
        const selectedCategory = $("commissionCategory").value;
        const categories = [...new Set(state.commissions.map(item => item.serviceCategory).filter(Boolean))].sort();
        $("commissionCategory").innerHTML = '<option value="">All categories</option>'
          + categories.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("");
        $("commissionCategory").value = categories.includes(selectedCategory) ? selectedCategory : "";
      }
      $("financeMessage").textContent = `${state.commissions.length} commission record${state.commissions.length === 1 ? "" : "s"} loaded from Firestore.`;
      $("financeMessage").classList.remove("is-error");
      if (isPayoutPage) renderPayouts();
      else renderCommissions();
    }, error => report(error, "load commissions"));
    if (isPayoutPage) {
      onSnapshot(collection(db, "payouts"), snapshot => {
        state.payouts = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        renderPayouts();
      }, error => report(error, "load payout history"));
    }
  }
}
