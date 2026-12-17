import { initShell, toast } from "./app.js";
import { requireAuth } from "./guards.js";
import { auth, db } from "./firebase-config.js";
import {
  addDoc, collection, doc, getDoc, onSnapshot, query, serverTimestamp, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { displayDate, escapeHtml } from "./admin-ui.js";

const $ = id => document.getElementById(id);
const session = requireAuth(["Customer", "Service Provider"]);

function currentUser() {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      if (user) resolve(user);
      else reject(new Error("Please sign in again to submit a complaint."));
    }, reject);
  });
}

function renderComplaints(items) {
  $("myComplaints").innerHTML = items.length ? `
    <table><thead><tr><th>Submitted</th><th>Booking</th><th>Details</th><th>Status</th><th>Admin response</th></tr></thead>
    <tbody>${items.map(item => `<tr><td>${escapeHtml(displayDate(item.createdAt))}</td>
      <td>${escapeHtml(item.bookingId || "General")}</td><td>${escapeHtml(item.details)}</td>
      <td><span class="badge badge-${item.status === "RESOLVED" ? "success" : ["PENDING", "IN_PROGRESS"].includes(item.status) ? "warning" : "danger"}">${escapeHtml(item.status)}</span></td>
      <td>${escapeHtml(item.adminResponse || "Awaiting response")}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">You have not submitted any complaints.</div>';
}

if (session) {
  initShell(session.role);
  $("complaintNav").innerHTML = session.role === "Customer"
    ? '<a href="dashboard.html">Overview</a><a href="explore.html">Explore</a><a href="bookings.html">My bookings</a><a class="active" href="complaints.html">Complaints</a>'
    : '<a href="../provider/dashboard.html">Overview</a><a href="../provider/appointments.html">Appointments</a><a href="../provider/earnings.html">Earnings</a><a class="active" href="complaints.html">Complaints</a>';
  try {
    const user = await currentUser();
    if (user.uid !== session.uid) throw new Error("The signed-in account does not match this profile.");
    const userSnapshot = await getDoc(doc(db, "users", user.uid));
    const role = userSnapshot.data()?.role;
    if (!userSnapshot.exists() || !["Customer", "Service Provider"].includes(role)) {
      throw new Error("A valid customer or provider profile is required.");
    }

    const bookingField = role === "Customer" ? "customerId" : "providerId";
    onSnapshot(query(collection(db, "bookings"), where(bookingField, "==", user.uid)), snapshot => {
      const bookings = snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      const select = $("complaintBooking");
      const selected = select.value;
      select.innerHTML = '<option value="">General complaint</option>' + bookings.map(booking =>
        `<option value="${escapeHtml(booking.id)}">${escapeHtml(booking.id)} · ${escapeHtml(booking.requirements || booking.service || "Visit request")} · ${escapeHtml(booking.date || "")}</option>`
      ).join("");
      if (bookings.some(item => item.id === selected)) select.value = selected;
    }, error => {
      console.error("Could not load eligible complaint bookings:", error);
      toast("Booking list could not be loaded. A general complaint can still be submitted.", "error");
    });

    onSnapshot(query(collection(db, "complaints"), where("userId", "==", user.uid)), snapshot => {
      const items = snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => String(b.createdAt?.toDate?.() || b.createdAt || "")
          .localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
      $("complaintMessage").textContent = `${items.length} complaint${items.length === 1 ? "" : "s"} loaded.`;
      $("complaintMessage").classList.remove("is-error");
      renderComplaints(items);
    }, error => {
      console.error("Could not load your complaints:", error);
      $("complaintMessage").textContent = "Complaints could not be loaded from Firestore.";
      $("complaintMessage").classList.add("is-error");
      toast("Complaints could not be loaded. Check your connection and Firestore rules.", "error");
    });

    $("complaintForm").addEventListener("submit", async event => {
      event.preventDefault();
      const details = $("complaintDetails").value.trim();
      if (details.length < 10 || details.length > 3000) {
        $("complaintError").textContent = "Enter complaint details between 10 and 3,000 characters.";
        return;
      }
      const button = $("submitComplaint");
      button.disabled = true;
      button.textContent = "Submitting…";
      $("complaintError").textContent = "";
      try {
        await addDoc(collection(db, "complaints"), {
          userId: user.uid,
          role,
          bookingId: $("complaintBooking").value,
          details,
          status: "PENDING",
          adminResponse: "",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        $("complaintForm").reset();
        toast("Complaint submitted.", "success");
      } catch (error) {
        console.error("Could not submit complaint:", error);
        $("complaintError").textContent = error.message || "Complaint could not be submitted.";
        toast($("complaintError").textContent, "error");
      } finally {
        button.disabled = false;
        button.textContent = "Submit complaint";
      }
    });
  } catch (error) {
    console.error("Could not initialize complaints:", error);
    $("complaintMessage").textContent = error.message || "Complaint page could not be initialized.";
    $("complaintMessage").classList.add("is-error");
    toast($("complaintMessage").textContent, "error");
  }
}
