import { initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { displayDate, errorMessage, escapeHtml } from "./admin-ui.js";

const $ = id => document.getElementById(id);
const state = { packages: [], requests: [], listings: [], editingId: "" };

function report(error, action) {
  console.error(`Could not ${action}:`, error);
  const message = errorMessage(error, action);
  $("featuredMessage").textContent = message;
  $("featuredMessage").classList.add("is-error");
  toast(message, "error");
}

function renderPackages() {
  $("packageTable").innerHTML = state.packages.length ? `
    <table><thead><tr><th>Package</th><th>Price</th><th>Duration</th><th>Description</th><th>Availability</th><th>Action</th></tr></thead>
    <tbody>${state.packages.map(item => `<tr><td><strong>${escapeHtml(item.name)}</strong><small class="table-subtext">${escapeHtml(item.id)}</small></td>
      <td>${money(item.price)}</td><td>${Number(item.durationDays)} days</td><td>${escapeHtml(item.description || "—")}</td>
      <td><span class="badge badge-${item.active ? "success" : "danger"}">${item.active ? "ACTIVE" : "INACTIVE"}</span></td>
      <td><button class="btn btn-sm btn-outline" type="button" data-edit-package="${escapeHtml(item.id)}">Edit</button>
        <button class="btn btn-sm btn-outline" type="button" data-toggle-package="${escapeHtml(item.id)}" data-active="${item.active === true}">${item.active ? "Disable" : "Enable"}</button></td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">No featured packages configured. Add a package to accept provider requests.</div>';
}

function renderRequests() {
  const rows = state.requests.slice().sort((a, b) =>
    String(b.createdAt?.toDate?.() || b.createdAt || "").localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
  $("featuredTable").innerHTML = rows.length ? `
    <table><thead><tr><th>Provider</th><th>Package</th><th>Price / duration</th><th>Approval</th><th>Payment</th><th>Requested</th><th>Action</th></tr></thead>
    <tbody>${rows.map(item => {
      const actions = item.status === "PENDING"
        ? `<button class="btn btn-sm btn-primary" type="button" data-feature-action="APPROVED" data-feature-id="${escapeHtml(item.id)}">Approve</button>
           <button class="btn btn-sm btn-danger" type="button" data-feature-action="REJECTED" data-feature-id="${escapeHtml(item.id)}">Reject</button>`
        : "—";
      const approvalStatus = item.approvalStatus || (item.status === "PAYMENT_PENDING" ? "APPROVED" : item.status);
      return `<tr><td>${escapeHtml(item.providerName || item.providerId || "—")}<small class="table-subtext">${escapeHtml(item.providerId || "")}</small></td>
        <td>${escapeHtml(item.packageName || item.packageId || "—")}</td>
        <td>${item.price === undefined ? "Set on approval" : `${money(item.price)} · ${Number(item.durationDays)} days`}</td>
        <td><span class="badge badge-${["APPROVED", "ACTIVE"].includes(approvalStatus) ? "success" : approvalStatus === "PENDING" ? "warning" : "danger"}">${escapeHtml(approvalStatus || "UNKNOWN")}</span></td>
        <td>${escapeHtml(item.paymentStatus || "UNPAID")}</td>
        <td>${escapeHtml(displayDate(item.createdAt))}</td><td>${actions}</td></tr>`;
    }).join("")}</tbody></table>` : '<div class="empty-state">No provider requests yet.</div>';
}

function renderListings() {
  const rows = state.listings.filter(item => ["ACTIVE", "EXPIRED"].includes(item.status)).slice().sort((a, b) =>
    String(b.startAt?.toDate?.() || b.startAt || "").localeCompare(String(a.startAt?.toDate?.() || a.startAt || "")));
  $("activeFeaturedTable").innerHTML = rows.length ? `
    <table><thead><tr><th>Provider</th><th>Package</th><th>Price</th><th>Status</th><th>Start</th><th>Expiry</th></tr></thead>
    <tbody>${rows.map(item => `<tr><td>${escapeHtml(item.providerName || item.providerId)}</td><td>${escapeHtml(item.packageName || "—")}</td>
      <td>${money(item.amount)}</td><td><span class="badge badge-${item.status === "ACTIVE" ? "success" : "danger"}">${escapeHtml(item.status)}</span></td>
      <td>${escapeHtml(displayDate(item.startAt))}</td><td>${escapeHtml(displayDate(item.expiresAt))}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">No activated featured listings yet.</div>';
}

function resetPackageForm() {
  $("featuredPackageForm").reset();
  state.editingId = "";
  $("packageId").disabled = false;
  $("savePackage").textContent = "Add package";
  $("cancelPackageEdit").hidden = true;
  $("packageError").textContent = "";
}

async function reviewRequest(button, session) {
  const request = state.requests.find(item => item.id === button.dataset.featureId);
  const action = button.dataset.featureAction;
  if (!request || request.status !== "PENDING") return;
  button.disabled = true;
  try {
    const requestRef = doc(db, "featuredRequests", request.id);
    await runTransaction(db, async transaction => {
      const current = await transaction.get(requestRef);
      if (!current.exists() || current.data().status !== "PENDING") {
        throw new Error("This featured request has already changed.");
      }
      if (action === "REJECTED") {
        transaction.update(requestRef, {
          status: "REJECTED",
          approvalStatus: "REJECTED",
          reviewedBy: session.uid,
          updatedAt: serverTimestamp()
        });
        return;
      }
      const packageRef = doc(db, "featuredPackages", current.data().packageId);
      const packageSnapshot = await transaction.get(packageRef);
      if (!packageSnapshot.exists() || packageSnapshot.data().active !== true) {
        throw new Error("The requested featured package is no longer active.");
      }
      transaction.update(requestRef, {
        status: "APPROVED",
        approvalStatus: "APPROVED",
        packageName: packageSnapshot.data().name,
        price: Number(packageSnapshot.data().price),
        durationDays: Number(packageSnapshot.data().durationDays),
        reviewedBy: session.uid,
        updatedAt: serverTimestamp()
      });
    });
    toast(action === "APPROVED" ? "Featured request approved; provider can pay to activate it." : "Featured request rejected.", "success");
  } catch (error) {
    report(error, "review featured request");
    button.disabled = false;
  }
}

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  if (!db) {
    report(new Error("Firebase is not initialized."), "load featured listings");
  } else {
    $("featuredPackageForm").addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const id = String(data.get("id") || "").trim().toUpperCase();
      const name = String(data.get("name") || "").trim();
      const price = Number(data.get("price"));
      const durationDays = Number(data.get("durationDays"));
      const description = String(data.get("description") || "").trim();
      if (!/^[A-Z0-9_-]{2,24}$/.test(id) || !name || name.length > 60
        || !Number.isFinite(price) || price < 1 || price > 1000000
        || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650
        || description.length > 300) {
        $("packageError").textContent = "Enter a valid package ID, name, price, duration, and description.";
        return;
      }
      $("savePackage").disabled = true;
      try {
        const reference = doc(db, "featuredPackages", state.editingId || id);
        await runTransaction(db, async transaction => {
          const current = await transaction.get(reference);
          const now = serverTimestamp();
          transaction.set(reference, {
            name, price, durationDays, description,
            active: current.exists() ? current.data().active !== false : true,
            createdAt: current.exists() ? current.data().createdAt : now,
            updatedAt: now,
            updatedBy: session.uid
          });
        });
        resetPackageForm();
        toast("Featured package saved.", "success");
      } catch (error) {
        console.error("Could not save featured package:", error);
        $("packageError").textContent = errorMessage(error, "save featured package");
      } finally {
        $("savePackage").disabled = false;
      }
    });
    $("cancelPackageEdit").onclick = resetPackageForm;
    $("packageTable").onclick = event => {
      const button = event.target.closest("[data-edit-package]");
      if (!button) return;
      const item = state.packages.find(candidate => candidate.id === button.dataset.editPackage);
      if (!item) return;
      state.editingId = item.id;
      $("packageId").value = item.id;
      $("packageId").disabled = true;
      $("packageName").value = item.name;
      $("packagePrice").value = item.price;
      $("packageDuration").value = item.durationDays;
      $("packageDescription").value = item.description || "";
      $("savePackage").textContent = "Save package";
      $("cancelPackageEdit").hidden = false;
    };
    $("packageTable").addEventListener("click", async event => {
      const button = event.target.closest("[data-toggle-package]");
      if (!button) return;
      button.disabled = true;
      try {
        await updateDoc(doc(db, "featuredPackages", button.dataset.togglePackage), {
          active: button.dataset.active !== "true",
          updatedAt: serverTimestamp(),
          updatedBy: session.uid
        });
        toast("Featured package availability updated.", "success");
      } catch (error) {
        report(error, "update featured package");
        button.disabled = false;
      }
    });
    $("featuredTable").onclick = event => {
      const button = event.target.closest("[data-feature-action]");
      if (button) reviewRequest(button, session);
    };
    onSnapshot(collection(db, "featuredPackages"), snapshot => {
      state.packages = snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => a.name.localeCompare(b.name));
      renderPackages();
      $("featuredMessage").textContent = `${state.packages.length} featured package${state.packages.length === 1 ? "" : "s"} loaded.`;
      $("featuredMessage").classList.remove("is-error");
    }, error => report(error, "load featured packages"));
    onSnapshot(collection(db, "featuredRequests"), snapshot => {
      state.requests = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      renderRequests();
    }, error => report(error, "load featured requests"));
    onSnapshot(collection(db, "featuredListings"), snapshot => {
      state.listings = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      renderListings();
    }, error => report(error, "load featured listings"));
  }
}
