
import { initShell, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { auth, db } from "./firebase-config.js";

import {
  collection,
  onSnapshot,
  doc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

import {
  displayDate,
  escapeHtml,
  errorMessage
} from "./admin-ui.js";

const $ = id => document.getElementById(id);

let complaints = [];
let unsubscribe = null;

function showError(error, action) {
  console.error(`Could not ${action}:`, error);

  const message = errorMessage(error, action);
  $("complaintMessage").textContent = message;
  $("complaintMessage").classList.add("error");

  toast(message, "error");
}

function updateCounts() {
  $("totalCount").textContent = complaints.length;

  $("pendingCount").textContent =
    complaints.filter(c => c.status === "PENDING").length;

  $("progressCount").textContent =
    complaints.filter(c => c.status === "IN_PROGRESS").length;

  $("resolvedCount").textContent =
    complaints.filter(c => c.status === "RESOLVED").length;
}

function renderComplaints() {
  const search = $("searchComplaint").value.trim().toLowerCase();
  const selectedStatus = $("statusFilter").value;

  const filtered = complaints.filter(item => {
    const matchesSearch =
      !search ||
      `${item.id} ${item.userId} ${item.bookingId} ${item.details}`
        .toLowerCase().includes(search);

    const matchesStatus =
      !selectedStatus || item.status === selectedStatus;

    return matchesSearch && matchesStatus;
  });

  if (!filtered.length) {
    $("complaintTable").innerHTML = `
      <div class="empty-state">
        No complaints found.
      </div>`;
    return;
  }

  $("complaintTable").innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Complaint ID</th>
          <th>User ID</th>
          <th>Role</th>
          <th>Booking ID</th>
          <th>Complaint Details</th>
          <th>Status</th>
          <th>Admin Response</th>
          <th>Date</th>
          <th>Action</th>
        </tr>
      </thead>

      <tbody>
        ${filtered.map(item => `
          <tr>
            <td>${escapeHtml(item.id)}</td>

            <td>${escapeHtml(item.userId)}</td>

            <td>${escapeHtml(item.role)}</td>

            <td>${escapeHtml(item.bookingId || "General")}</td>

            <td>
              <div class="complaint-details">
                ${escapeHtml(item.details)}
              </div>
            </td>

            <td>
              <span class="badge badge-${
                item.status === "RESOLVED" ? "success" :
                item.status === "PENDING" || item.status === "IN_PROGRESS"
                  ? "warning" : "danger"
              }">
                ${escapeHtml(item.status)}
              </span>
            </td>

            <td>
              <div class="response-cell">
                ${escapeHtml(item.adminResponse || "No response yet")}
              </div>
            </td>

            <td>${escapeHtml(displayDate(item.createdAt))}</td>

            <td>
              <button
                class="btn btn-sm btn-primary"
                type="button"
                data-edit="${escapeHtml(item.id)}">
                Update
              </button>
            </td>
          </tr>
        `).join("")}
      </tbody>
    </table>`;
}

function openResponseDialog(id) {
  const complaint = complaints.find(item => item.id === id);
  if (!complaint) return;

  $("selectedComplaintId").value = id;
  $("complaintStatus").value = complaint.status || "PENDING";
  $("adminResponse").value = complaint.adminResponse || "";
  $("responseError").textContent = "";

  $("responseDialog").showModal();
}

async function saveResponse(event) {
  event.preventDefault();

  const id = $("selectedComplaintId").value;
  const status = $("complaintStatus").value;
  const response = $("adminResponse").value.trim();

  if (!["PENDING", "IN_PROGRESS", "RESOLVED", "REJECTED"].includes(status)) {
    $("responseError").textContent = "Select a valid complaint status.";
    return;
  }

  if (response.length > 1200) {
    $("responseError").textContent =
      "Response cannot exceed 1200 characters.";
    return;
  }

  const button = $("saveResponse");
  button.disabled = true;
  button.textContent = "Saving...";

  try {
    await updateDoc(doc(db, "complaints", id), {
      status,
      adminResponse: response,
      updatedAt: serverTimestamp()
    });

    $("responseDialog").close();
    toast("Complaint updated successfully.", "success");

  } catch (error) {
    console.error("Complaint update failed:", error);
    $("responseError").textContent =
      errorMessage(error, "update complaint");
  } finally {
    button.disabled = false;
    button.textContent = "Save Update";
  }
}

async function startComplaintManagement() {
  const session = await requireAdmin();

  if (!session) return;

  initShell("Administrator");

  if (!db || !auth?.currentUser) {
    $("complaintMessage").textContent =
      "Firebase is not initialized or admin is not signed in.";
    return;
  }

  $("searchComplaint").addEventListener("input", renderComplaints);
  $("statusFilter").addEventListener("change", renderComplaints);

  $("complaintTable").addEventListener("click", event => {
    const button = event.target.closest("[data-edit]");
    if (button) openResponseDialog(button.dataset.edit);
  });

  $("responseForm").addEventListener("submit", saveResponse);

  $("closeDialog").addEventListener("click", () => {
    $("responseDialog").close();
  });

  unsubscribe = onSnapshot(
    collection(db, "complaints"),

    snapshot => {
      complaints = snapshot.docs.map(item => ({
        ...item.data(),
        id: item.id
      }));

      complaints.sort((a, b) => {
        const dateA = a.createdAt?.toMillis?.() || 0;
        const dateB = b.createdAt?.toMillis?.() || 0;
        return dateB - dateA;
      });

      $("complaintMessage").textContent =
        `${complaints.length} complaints loaded from Firebase.`;

      $("complaintMessage").classList.remove("error");

      updateCounts();
      renderComplaints();
    },

    error => showError(error, "load complaints")
  );
}

window.addEventListener("pagehide", () => {
  if (unsubscribe) unsubscribe();
});

startComplaintManagement().catch(error => {
  showError(error, "initialize complaint management");
});
