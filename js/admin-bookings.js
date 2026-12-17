import { formatTimeRange, initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import { collection, onSnapshot } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { updateBooking } from "./booking.js";
import { displayDate, errorMessage, escapeHtml, paginate, renderPager } from "./admin-ui.js";

const PAGE_SIZE = 10;
const transitions = {
  PENDING: ["ACCEPTED", "REJECTED", "CANCELLED"],
  ACCEPTED: ["CONFIRMED", "REJECTED", "CANCELLED", "IN_PROGRESS"],
  CONFIRMED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "DISPUTED"],
  COMPLETED: ["DISPUTED"],
  REJECTED: ["CANCELLED"],
  CANCELLED: [],
  DISPUTED: ["COMPLETED", "CANCELLED"]
};
const state = { bookings: [], page: 1, selectedId: null };
const $ = id => document.getElementById(id);

function badge(value) {
  const status = String(value || "PENDING");
  const kind = ["COMPLETED", "ACCEPTED", "CONFIRMED"].includes(status) ? "success"
    : ["PENDING", "IN_PROGRESS"].includes(status) ? "warning" : "danger";
  return `<span class="badge badge-${kind}">${escapeHtml(status.replaceAll("_", " "))}</span>`;
}

function report(error, action) {
  console.error(`Could not ${action}:`, error);
  const message = errorMessage(error, action);
  $("bookingMessage").textContent = message;
  $("bookingMessage").classList.add("is-error");
  toast(message, "error");
}

function getFiltered() {
  const search = $("bookingSearch").value.trim().toLowerCase();
  const status = $("bookingStatus").value;
  const from = $("bookingFrom").value;
  const to = $("bookingTo").value;
  return state.bookings.filter(booking => {
    const searchable = `${booking.id} ${booking.customerName || ""} ${booking.providerName || ""} ${booking.requirements || ""} ${booking.service || ""} ${booking.customerId || ""} ${booking.providerId || ""}`.toLowerCase();
    return (!search || searchable.includes(search))
      && (!status || booking.status === status)
      && (!from || String(booking.date || "") >= from)
      && (!to || String(booking.date || "") <= to);
  }).sort((a, b) => `${b.date || ""} ${b.time || ""}`.localeCompare(`${a.date || ""} ${a.time || ""}`));
}

function render() {
  const result = paginate(getFiltered(), state.page, PAGE_SIZE);
  state.page = result.page;
  $("bookingTable").innerHTML = result.items.length ? `
    <table><thead><tr><th>Booking</th><th>Customer</th><th>Provider</th><th>Work requested / date</th><th>Amount</th><th>Payment</th><th>Status</th><th>Details</th></tr></thead>
    <tbody>${result.items.map(booking => `<tr>
      <td><strong>${escapeHtml(booking.id || "—")}</strong><small class="table-subtext">${escapeHtml(displayDate(booking.createdAt))}</small></td>
      <td>${escapeHtml(booking.customerName || booking.customerId || "—")}</td>
      <td>${escapeHtml(booking.providerName || booking.providerId || "—")}</td>
      <td>${escapeHtml(booking.requirements || booking.service || "—")}<small class="table-subtext">${escapeHtml(`${booking.date || "—"} ${formatTimeRange(booking.time, booking.endTime)}`)}</small></td>
      <td>${money(booking.amount)}</td><td>${escapeHtml(booking.paymentMethod || "—")}</td><td>${badge(booking.status)}</td>
      <td><button class="btn btn-sm btn-outline" type="button" data-open-booking="${escapeHtml(booking.id)}">Review</button></td>
    </tr>`).join("")}</tbody></table>` : '<div class="empty-state">No Firestore bookings match these filters.</div>';
  renderPager($("bookingPager"), result.page, result.pageCount, page => { state.page = page; render(); });
}

function openBooking(booking) {
  state.selectedId = booking.id;
  $("bookingDetails").innerHTML = `
    <div class="detail-grid">
      <div class="detail-item"><strong>Booking ID</strong><span>${escapeHtml(booking.id)}</span></div>
      <div class="detail-item"><strong>Status</strong><span>${badge(booking.status)}</span></div>
      <div class="detail-item"><strong>Customer</strong><span>${escapeHtml(booking.customerName || "—")} (${escapeHtml(booking.customerId || "—")})</span></div>
      <div class="detail-item"><strong>Provider</strong><span>${escapeHtml(booking.providerName || "—")} (${escapeHtml(booking.providerId || "—")})</span></div>
      <div class="detail-item"><strong>Work requested</strong><span>${escapeHtml(booking.requirements || booking.service || "—")}</span></div>
      <div class="detail-item"><strong>Schedule</strong><span>${escapeHtml(`${booking.date || "—"} ${formatTimeRange(booking.time, booking.endTime)}`)}</span></div>
      <div class="detail-item"><strong>Amount / payment</strong><span>${money(booking.amount)} · ${escapeHtml(booking.paymentMethod || "—")}</span></div>
      <div class="detail-item"><strong>Submitted</strong><span>${escapeHtml(displayDate(booking.createdAt))}</span></div>
      <div class="detail-item"><strong>Address</strong><span>${escapeHtml(booking.address || "—")}</span></div>
      <div class="detail-item"><strong>Requirements</strong><p>${escapeHtml(booking.requirements || "—")}</p></div>
      <div class="detail-item"><strong>Previous admin note</strong><p>${escapeHtml(booking.adminNote || "—")}</p></div>
    </div>`;
  const options = [booking.status, ...(transitions[booking.status] || [])];
  $("bookingStatusEdit").innerHTML = [...new Set(options)].map(status =>
    `<option value="${escapeHtml(status)}">${escapeHtml(status.replaceAll("_", " "))}</option>`
  ).join("");
  $("bookingStatusEdit").value = booking.status;
  $("bookingAdminNote").value = booking.adminNote || "";
  $("bookingFormError").textContent = "";
  if (!$("bookingDialog").open) $("bookingDialog").showModal();
}

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  if (!db) {
    $("bookingMessage").textContent = "Firebase is not configured; bookings require Firestore.";
    $("bookingMessage").classList.add("is-error");
  } else {
    for (const id of ["bookingSearch", "bookingStatus", "bookingFrom", "bookingTo"]) {
      $(id).addEventListener(id === "bookingSearch" ? "input" : "change", () => { state.page = 1; render(); });
    }
    $("bookingTable").onclick = event => {
      const button = event.target.closest("[data-open-booking]");
      if (button) {
        const booking = state.bookings.find(item => item.id === button.dataset.openBooking);
        if (booking) openBooking(booking);
      }
    };
    $("bookingForm").onsubmit = async event => {
      event.preventDefault();
      const booking = state.bookings.find(item => item.id === state.selectedId);
      if (!booking) return;
      const status = $("bookingStatusEdit").value;
      const note = $("bookingAdminNote").value.trim();
      if (status === booking.status && note === (booking.adminNote || "")) {
        $("bookingFormError").textContent = "Choose a new status or change the administrator note.";
        return;
      }
      if (["CANCELLED", "REJECTED"].includes(status)
        && status !== booking.status
        && !window.confirm(`Change this booking to ${status.toLowerCase()}?`)) return;
      try {
        const updated = await updateBooking(booking.id, status, { adminNote: note });
        $("bookingDialog").close();
        $("bookingMessage").textContent = status === "COMPLETED" && !updated.commissionRecorded
          ? "Booking completed, but its commission configuration is missing and no commission record was created."
          : "Booking changes saved.";
        $("bookingMessage").classList.remove("is-error");
        toast($("bookingMessage").textContent, status === "COMPLETED" && !updated.commissionRecorded ? "error" : "success");
      } catch (error) {
        $("bookingFormError").textContent = errorMessage(error, "update booking");
        report(error, "update booking");
      }
    };
    document.querySelectorAll("[data-close-dialog]").forEach(button => button.onclick = () => $("bookingDialog").close());
    onSnapshot(collection(db, "bookings"), snapshot => {
      state.bookings = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      $("bookingMessage").textContent = `${state.bookings.length} booking${state.bookings.length === 1 ? "" : "s"} loaded from Firestore.`;
      $("bookingMessage").classList.remove("is-error");
      render();
    }, error => report(error, "load bookings"));
  }
}
