import { initShell, money, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import {
  collection, doc, onSnapshot, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { displayDate, errorMessage, escapeHtml } from "./admin-ui.js";

const $ = id => document.getElementById(id);
const standardPlans = [
  { id: "FREE", name: "FREE", price: 0, durationDays: 30, description: "Basic provider presence" },
  { id: "SILVER", name: "SILVER", price: 199, durationDays: 30, description: "Improved provider visibility" },
  { id: "GOLD", name: "GOLD", price: 399, durationDays: 30, description: "Priority provider placement" },
  { id: "PREMIUM", name: "PREMIUM", price: 699, durationDays: 30, description: "Maximum provider visibility" }
];
const state = { plans: [], subscriptions: [] };

function report(error, action) {
  console.error(`Could not ${action}:`, error);
  const message = errorMessage(error, action);
  $("subscriptionMessage").textContent = message;
  $("subscriptionMessage").classList.add("is-error");
  toast(message, "error");
}

function renderPlans() {
  $("planTable").innerHTML = state.plans.length ? `
    <table><thead><tr><th>Plan</th><th>Price</th><th>Duration</th><th>Description</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${state.plans.map(plan => `<tr>
      <td><strong>${escapeHtml(plan.name)}</strong><small class="table-subtext">${escapeHtml(plan.id)}</small></td>
      <td>${money(plan.price)}</td><td>${Number(plan.durationDays)} days</td><td>${escapeHtml(plan.description || "—")}</td>
      <td><span class="badge badge-${plan.active ? "success" : "danger"}">${plan.active ? "ACTIVE" : "INACTIVE"}</span></td>
      <td><button class="btn btn-sm btn-outline" type="button" data-edit-plan="${escapeHtml(plan.id)}">Edit</button></td>
    </tr>`).join("")}</tbody></table>` : '<div class="empty-state">No subscription plans configured yet. Create the standard plans or add a plan.</div>';
}

function renderSubscriptions() {
  const now = Date.now();
  const sorted = state.subscriptions.slice().sort((a, b) =>
    String(b.createdAt?.toDate?.() || b.createdAt || "").localeCompare(String(a.createdAt?.toDate?.() || a.createdAt || "")));
  $("subscriptionTable").innerHTML = sorted.length ? `
    <table><thead><tr><th>Provider</th><th>Plan</th><th>Amount</th><th>Status</th><th>Start</th><th>Expiry</th><th>Action</th></tr></thead>
    <tbody>${sorted.map(item => {
      const expiry = item.expiresAt?.toDate ? item.expiresAt.toDate().getTime() : new Date(item.expiresAt || 0).getTime();
      const status = item.status === "ACTIVE" && expiry <= now ? "EXPIRED" : item.status;
      return `<tr><td>${escapeHtml(item.userId || "—")}</td><td>${escapeHtml(item.planName || item.planId || "—")}</td>
        <td>${money(item.amount)}</td><td><span class="badge badge-${status === "ACTIVE" ? "success" : status === "PENDING" ? "warning" : "danger"}">${escapeHtml(status || "UNKNOWN")}</span></td>
        <td>${escapeHtml(displayDate(item.startAt))}</td><td>${escapeHtml(displayDate(item.expiresAt))}</td>
        <td>${status === "ACTIVE" ? `<button class="btn btn-sm btn-danger" type="button" data-cancel-subscription="${escapeHtml(item.id)}">Cancel</button>` : "—"}</td></tr>`;
    }).join("")}</tbody></table>` : '<div class="empty-state">No subscription records yet.</div>';
}

function openPlan(plan) {
  const form = $("planForm");
  form.reset();
  form.elements.id.value = plan?.id || "";
  form.elements.id.disabled = Boolean(plan);
  form.elements.name.value = plan?.name || "";
  form.elements.price.value = plan?.price ?? 0;
  form.elements.durationDays.value = plan?.durationDays ?? 30;
  form.elements.description.value = plan?.description || "";
  form.elements.active.checked = plan ? plan.active === true : true;
  $("planDialogTitle").textContent = plan ? "Edit subscription plan" : "Add subscription plan";
  $("planFormError").textContent = "";
  $("planDialog").showModal();
  form.elements.name.focus();
}

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  if (!db) {
    report(new Error("Firebase is not initialized."), "load subscription management");
  } else {
    $("addPlan").onclick = () => openPlan(null);
    document.querySelectorAll("[data-close-plan]").forEach(button =>
      button.addEventListener("click", () => $("planDialog").close()));
    $("planTable").onclick = event => {
      const button = event.target.closest("[data-edit-plan]");
      if (button) openPlan(state.plans.find(plan => plan.id === button.dataset.editPlan));
    };
    $("planForm").addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const id = String(data.get("id") || "").trim().toUpperCase();
      const name = String(data.get("name") || "").trim();
      const price = Number(data.get("price"));
      const durationDays = Number(data.get("durationDays"));
      const description = String(data.get("description") || "").trim();
      if (!/^[A-Z0-9_-]{2,24}$/.test(id) || !name || name.length > 60
        || !Number.isFinite(price) || price < 0 || price > 1000000
        || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650
        || description.length > 500) {
        $("planFormError").textContent = "Enter a valid plan ID, name, price, duration, and description.";
        return;
      }
      const button = $("savePlan");
      button.disabled = true;
      try {
        const reference = doc(db, "subscriptionPlans", id);
        await runTransaction(db, async transaction => {
          const current = await transaction.get(reference);
          const now = serverTimestamp();
          transaction.set(reference, {
            name, price, durationDays, description,
            active: $("planActive").checked,
            createdAt: current.exists() ? current.data().createdAt : now,
            updatedAt: now,
            updatedBy: session.uid
          });
        });
        $("planDialog").close();
        toast("Subscription plan saved.", "success");
      } catch (error) {
        console.error("Could not save subscription plan:", error);
        $("planFormError").textContent = errorMessage(error, "save subscription plan");
      } finally {
        button.disabled = false;
      }
    });
    $("seedPlans").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await runTransaction(db, async transaction => {
          const references = standardPlans.map(plan => doc(db, "subscriptionPlans", plan.id));
          const snapshots = await Promise.all(references.map(reference => transaction.get(reference)));
          const now = serverTimestamp();
          snapshots.forEach((snapshot, index) => {
            if (!snapshot.exists()) transaction.create(references[index], {
              ...standardPlans[index], active: true, createdAt: now, updatedAt: now
            });
          });
        });
        toast("Standard subscription plans are ready.", "success");
      } catch (error) {
        report(error, "create standard subscription plans");
      } finally {
        button.disabled = false;
      }
    });
    $("subscriptionTable").onclick = async event => {
      const button = event.target.closest("[data-cancel-subscription]");
      if (!button || !window.confirm("Cancel this provider subscription?")) return;
      button.disabled = true;
      try {
        const reference = doc(db, "subscriptions", button.dataset.cancelSubscription);
        await runTransaction(db, async transaction => {
          const current = await transaction.get(reference);
          if (!current.exists() || current.data().status !== "ACTIVE") {
            throw new Error("This subscription is no longer active.");
          }
          transaction.update(reference, { status: "CANCELLED", updatedAt: serverTimestamp() });
        });
        toast("Subscription cancelled.", "success");
      } catch (error) {
        report(error, "cancel subscription");
        button.disabled = false;
      }
    };
    onSnapshot(collection(db, "subscriptionPlans"), snapshot => {
      state.plans = snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => a.name.localeCompare(b.name));
      $("subscriptionMessage").textContent = `${state.plans.length} subscription plan${state.plans.length === 1 ? "" : "s"} loaded.`;
      $("subscriptionMessage").classList.remove("is-error");
      renderPlans();
    }, error => report(error, "load subscription plans"));
    onSnapshot(collection(db, "subscriptions"), snapshot => {
      state.subscriptions = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      renderSubscriptions();
    }, error => report(error, "load subscription records"));
  }
}
