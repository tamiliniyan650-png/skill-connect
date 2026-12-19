import { initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { displayDate, errorMessage, escapeHtml, paginate, renderPager } from "./admin-ui.js";

const isPayoutPage = location.pathname.toLowerCase().endsWith("/payouts.html");
const PAGE_SIZE = 10;
const state = { commissions: [], payouts: [], page: 1 };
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
    : ["PENDING", "REQUESTED"].includes(value) ? "warning" : "danger";
  return `<span class="badge badge-${kind}">${escapeHtml(value)}</span>`;
}

function canPayCommission(item) {
  if (["REFUND_PENDING", "REFUNDED"].includes(item.paymentStatus)
    || item.commissionStatus === "REFUNDED" || item.status === "REFUNDED") return false;
  if (item.commissionStatus === "EARNED") {
    return ["PAID", "PARTIALLY_REFUNDED"].includes(item.paymentStatus);
  }
  if (item.commissionStatus === "PENDING" && item.paymentStatus === "PAID") return true;
  return !item.commissionStatus && item.status === "PENDING" && !item.paymentStatus;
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
    .filter(item => ["REQUESTED", "APPROVED"].includes(item.status))
    .flatMap(item => Array.isArray(item.commissionIds) ? item.commissionIds : []));
  const providerIds = [...new Set(state.commissions
    .filter(item => canPayCommission(item) && payableProviderEarnings(item) > 0 && !reservedIds.has(item.id))
    .map(item => item.providerId).filter(Boolean))]
    .filter(id => !search || id.toLowerCase().includes(search)).sort();
  $("payoutTable").innerHTML = providerIds.length ? `
    <table><thead><tr><th>Provider ID</th><th>Available payable</th><th>Commission count</th></tr></thead>
    <tbody>${providerIds.map(providerId => {
      const pending = state.commissions.filter(item =>
        item.providerId === providerId && canPayCommission(item)
          && payableProviderEarnings(item) > 0 && !reservedIds.has(item.id));
      const total = pending.reduce((sum, item) => sum + payableProviderEarnings(item), 0);
      return `<tr><td>${escapeHtml(providerId)}</td><td>${money(total)}</td><td>${pending.length}</td></tr>`;
    }).join("")}</tbody></table>` : '<div class="empty-state">No provider payable balances found.</div>';

  const requests = state.payouts.filter(item => ["REQUESTED", "APPROVED"].includes(item.status))
    .filter(item => !search || `${item.providerId} ${item.providerName || ""}`.toLowerCase().includes(search));
  $("payoutRequests").innerHTML = requests.length ? `
    <table><thead><tr><th>Provider</th><th>Amount</th><th>Payment details</th><th>Requested</th><th>Action</th></tr></thead>
    <tbody>${requests.map(item => {
      const details = item.paymentMethod === "UPI"
        ? `UPI: ${escapeHtml(item.paymentDetails?.upiId || "—")}`
        : `${escapeHtml(item.paymentDetails?.accountName || "—")} · ${escapeHtml(item.paymentDetails?.accountNumber || "—")} · ${escapeHtml(item.paymentDetails?.ifsc || "—")}`;
      const actions = item.status === "REQUESTED"
        ? `<button class="btn btn-sm btn-outline" type="button" data-payout-action="APPROVED" data-payout-id="${escapeHtml(item.id)}">Approve</button>
           <button class="btn btn-sm btn-danger" type="button" data-payout-action="REJECTED" data-payout-id="${escapeHtml(item.id)}">Reject</button>`
        : `<button class="btn btn-sm btn-primary" type="button" data-payout-action="PAID" data-payout-id="${escapeHtml(item.id)}">Record external payout</button>`;
      return `<tr><td>${escapeHtml(item.providerName || item.providerId)}<small class="table-subtext">${escapeHtml(item.providerId)}</small></td>
        <td>${money(item.totalAmount)}</td><td>${details}</td><td>${escapeHtml(displayDate(item.createdAt))}</td><td>${actions}</td></tr>`;
    }).join("")}</tbody></table>`
    : '<div class="empty-state">No payout requests need review.</div>';

  $("payoutHistory").innerHTML = state.payouts.length ? `
    <table><thead><tr><th>Payout ID</th><th>Provider</th><th>Amount</th><th>Status</th><th>Commission records</th><th>Recorded</th><th>Recorded by</th></tr></thead>
    <tbody>${state.payouts.slice().sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "")
      .localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || ""))).map(item => `
      <tr><td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.providerName || item.providerId || "—")}</td>
      <td>${money(item.totalAmount)}</td><td>${statusBadge(item.status)}</td>
      <td>${Array.isArray(item.commissionIds) ? item.commissionIds.length : 0}</td>
      <td>${escapeHtml(displayDate(item.paidAt || item.createdAt))}</td><td>${escapeHtml(item.paidBy || "—")}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">No payout records yet.</div>';
}

async function handlePayoutAction(button, session) {
  const payout = state.payouts.find(item => item.id === button.dataset.payoutId);
  const action = button.dataset.payoutAction;
  if (!payout || !["APPROVED", "REJECTED", "PAID"].includes(action)) return;
  if (action === "PAID" && !window.confirm(
    `Confirm that ${money(payout.totalAmount)} was transferred externally to ${payout.providerName || payout.providerId}?`
  )) return;
  button.disabled = true;
  try {
    await runTransaction(db, async transaction => {
      const payoutRef = doc(db, "payouts", payout.id);
      const currentPayout = await transaction.get(payoutRef);
      if (!currentPayout.exists() || !["REQUESTED", "APPROVED"].includes(currentPayout.data().status)) {
        throw new Error("This payout request has already changed. Refresh and retry.");
      }
      if (action !== "PAID") {
        transaction.update(payoutRef, {
          status: action,
          reviewedBy: session.uid,
          updatedAt: serverTimestamp()
        });
        return;
      }
      if (currentPayout.data().status !== "APPROVED") {
        throw new Error("Approve the payout request before recording the external transfer.");
      }
      const commissionIds = currentPayout.data().commissionIds;
      if (!Array.isArray(commissionIds) || !commissionIds.length || commissionIds.length > 400) {
        throw new Error("This payout has no valid commission allocation.");
      }
      const currentCommissions = await Promise.all(commissionIds.map(id =>
        transaction.get(doc(db, "commissions", id))));
      if (currentCommissions.some(item => !item.exists()
        || !canPayCommission(item.data())
        || item.data().providerId !== currentPayout.data().providerId)) {
        throw new Error("One or more commission records changed. Refresh before recording payment.");
      }
      const actualTotal = currentCommissions.reduce((sum, item) =>
        sum + payableProviderEarnings(item.data()), 0);
      if (Math.abs(actualTotal - Number(currentPayout.data().totalAmount)) > 0.01) {
        throw new Error("The payout amount no longer matches its commission allocation.");
      }
      const paidAt = serverTimestamp();
      transaction.update(payoutRef, {
        status: "PAID",
        method: "External",
        paidAt,
        paidBy: session.uid,
        updatedAt: paidAt
      });
      commissionIds.forEach(id => transaction.update(doc(db, "commissions", id), {
        status: "PAID",
        commissionStatus: "PAID",
        payoutId: payout.id,
        updatedAt: paidAt
      }));
    });
    $("financeMessage").textContent = action === "PAID"
      ? "Payout recorded. No funds were transferred by SkillConnect."
      : `Payout request ${action.toLowerCase()}.`;
    $("financeMessage").classList.remove("is-error");
    toast($("financeMessage").textContent, "success");
  } catch (error) {
    report(error, "process payout request");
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
        if (button) handlePayoutAction(button, session);
      };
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
