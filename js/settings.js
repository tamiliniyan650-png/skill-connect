import { getSession, initShell, setSession, toast, refreshIcons } from "./app.js";
import { auth, db } from "./firebase-config.js";
import { requireAdmin, requireAuth } from "./guards.js";
import { getProvider, updateOwnProvider } from "./providers.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  reload,
  updatePassword,
  updateProfile,
  verifyBeforeUpdateEmail
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const role = document.body.dataset.settingsRole;
const session = role === "Administrator"
  ? await requireAdmin()
  : requireAuth([role]);

if (session) {
  try {
    await initializeSettings();
  } catch (error) {
    console.error("Could not initialize settings page:", error);
    toast(error.message || "Settings could not be loaded. Please try again.", "error");
  }
}

async function initializeSettings() {
  initShell(role);
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user || user.uid !== session.uid || !db) {
    throw new Error("Your signed-in account could not be verified. Sign in again.");
  }

  const currentUserProfile = await getDoc(doc(db, "users", user.uid));
  if (!currentUserProfile.exists()) {
    throw new Error("Your SkillConnect account profile could not be found.");
  }
  const userProfile = currentUserProfile.data();

  await synchronizeVerifiedEmail(user, userProfile);
  initializeTabs();
  initializePasswordControls(user);
  initializeEmailForm(user, role, userProfile);

  if (role === "Customer") {
    await initializeCustomer(user, userProfile);
  } else if (role === "Service Provider") {
    const provider = await getProvider(user.uid);
    if (!provider) throw new Error("Your provider profile could not be found.");
    await initializeProvider(user, userProfile, provider);
  } else if (role === "Administrator") {
    await initializeAdministrator(user, userProfile);
  } else {
    throw new Error("This settings page does not support the signed-in account role.");
  }
}

function initializeTabs() {
  const tabs = [...document.querySelectorAll("[data-settings-tab]")];
  const panels = [...document.querySelectorAll("[data-settings-panel]")];
  for (const button of tabs) {
    button.addEventListener("click", () => {
      const selected = button.dataset.settingsTab;
      tabs.forEach(tab => {
        if (tab.dataset.settingsTab === selected) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      });
      panels.forEach(panel => { panel.hidden = panel.dataset.settingsPanel !== selected; });
      refreshIcons();
    });
  }
  document.querySelectorAll("[data-close-dialog]").forEach(button => {
    button.addEventListener("click", () => button.closest("dialog")?.close());
  });
}

function showMessage(element, message, kind = "") {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("is-error", kind === "error");
  element.classList.toggle("is-success", kind === "success");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatDate(value, fallback = "Not available") {
  const date = value?.toDate ? value.toDate() : value instanceof Date ? value : new Date(value || "");
  return Number.isNaN(date.getTime())
    ? fallback
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function passwordProvider(user) {
  return user.providerData.some(provider => provider.providerId === "password");
}

async function reauthenticate(user, password) {
  if (passwordProvider(user)) {
    if (!password) throw new Error("Enter your current password to verify this change.");
    if (!user.email) throw new Error("The current account does not have an email address for verification.");
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
    return;
  }
  const googleProvider = user.providerData.some(provider => provider.providerId === "google.com");
  if (googleProvider) {
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
    return;
  }
  throw new Error("This sign-in method cannot be re-verified here. Sign in again before making this change.");
}

function initializePasswordControls(user) {
  const currentPassword = document.getElementById("currentPassword");
  if (currentPassword && !passwordProvider(user)) {
    currentPassword.required = false;
    currentPassword.disabled = true;
    currentPassword.placeholder = "Google sign-in will open for verification";
  }

  document.querySelectorAll("[data-password-toggle]").forEach(button => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
      button.setAttribute("aria-label", input.type === "password" ? "Show password" : "Hide password");
      button.innerHTML = `<i data-lucide="${input.type === "password" ? "eye" : "eye-off"}"></i>`;
      refreshIcons();
    });
  });

  const password = document.getElementById("newPassword");
  const strength = document.getElementById("passwordStrength");
  const label = document.getElementById("passwordStrengthLabel");
  password?.addEventListener("input", () => {
    const value = password.value;
    const score = [
      value.length >= 8,
      value.length >= 12,
      /[a-z]/.test(value) && /[A-Z]/.test(value),
      /\d/.test(value),
      /[^A-Za-z0-9]/.test(value)
    ].filter(Boolean).length;
    const width = value ? `${Math.min(100, score * 20)}%` : "0";
    if (strength) {
      strength.style.width = width;
      strength.style.background = score < 2 ? "#FB7185" : score < 4 ? "#FBBF24" : "#34D399";
    }
    if (label) label.textContent = !value ? "Use at least 8 characters."
      : score < 2 ? "Weak password"
        : score < 4 ? "Moderate password" : "Strong password";
  });

  document.getElementById("passwordForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = document.getElementById("passwordMessage");
    const current = form.elements.currentPassword.value;
    const next = form.elements.newPassword.value;
    const confirmation = form.elements.confirmPassword.value;
    if (next.length < 8 || next !== confirmation) {
      showMessage(message, next.length < 8
        ? "Choose a password with at least 8 characters."
        : "The new password and confirmation do not match.", "error");
      return;
    }
    button.disabled = true;
    showMessage(message, "");
    try {
      await reauthenticate(user, current);
      await updatePassword(user, next);
      form.reset();
      if (strength) strength.style.width = "0";
      if (label) label.textContent = "Use at least 8 characters.";
      showMessage(message, "Your password was updated.", "success");
    } catch (error) {
      console.error("Could not update account password:", error);
      showMessage(message, authErrorMessage(error), "error");
    } finally {
      button.disabled = false;
    }
  });
}

function authErrorMessage(error) {
  if (error.code === "auth/requires-recent-login") {
    return "Firebase requires a fresh sign-in. Sign out, sign in again, and retry.";
  }
  if (error.code === "auth/wrong-password" || error.code === "auth/invalid-credential") {
    return "The current password could not be verified.";
  }
  if (error.code === "auth/weak-password") return "Choose a stronger password.";
  if (error.code === "auth/email-already-in-use") return "That email is already used by another account.";
  return error.message || "Firebase could not complete this account change.";
}

async function synchronizeVerifiedEmail(user, profile) {
  await reload(user);
  if (!user.email || user.email === profile.email) return profile;
  await updateDoc(doc(db, "users", user.uid), {
    email: user.email,
    updatedAt: serverTimestamp()
  });
  return { ...profile, email: user.email };
}

function initializeEmailForm(user, accountRole, profile) {
  const form = document.getElementById(accountRole === "Administrator" ? "adminEmailForm" : "emailForm");
  if (!form) return;
  const message = document.getElementById(accountRole === "Administrator" ? "adminEmailMessage" : "emailMessage");
  const passwordInput = form.elements.currentPassword;
  if (passwordInput && !passwordProvider(user)) {
    passwordInput.required = false;
    passwordInput.disabled = true;
    passwordInput.placeholder = "Google sign-in will open for verification";
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const nextEmail = String(form.elements.email.value || "").trim();
    if (!nextEmail || nextEmail.toLowerCase() === String(user.email || "").toLowerCase()) {
      showMessage(message, "Enter a different valid email address.", "error");
      return;
    }
    button.disabled = true;
    showMessage(message, "");
    try {
      await reauthenticate(user, form.elements.currentPassword?.value || "");
      await verifyBeforeUpdateEmail(user, nextEmail);
      form.reset();
      showMessage(message, "A verification link was sent. Your registered email will update after you complete verification and sign in again.", "success");
    } catch (error) {
      console.error("Could not request an email change:", error);
      showMessage(message, authErrorMessage(error), "error");
    } finally {
      button.disabled = false;
    }
  });
}

function initializeProfileReset(form, fill) {
  form.addEventListener("reset", () => setTimeout(fill, 0));
}

async function initializeCustomer(user, initialProfile) {
  let profile = initialProfile;
  const accountForm = document.getElementById("accountForm");
  const fillAccountForm = () => {
    accountForm.elements.name.value = profile.name || profile.fullName || user.displayName || "";
    accountForm.elements.phone.value = profile.phone || "";
    document.getElementById("registeredEmail").textContent = user.email || profile.email || "Not available";
  };
  fillAccountForm();
  initializeProfileReset(accountForm, fillAccountForm);
  accountForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = accountForm.querySelector('button[type="submit"]');
    const message = document.getElementById("accountMessage");
    const name = accountForm.elements.name.value.trim();
    const phone = accountForm.elements.phone.value.trim();
    if (!name || name.length > 120 || phone.length > 30) {
      showMessage(message, "Enter a valid name and phone number.", "error");
      return;
    }
    button.disabled = true;
    showMessage(message, "");
    try {
      await updateDoc(doc(db, "users", user.uid), {
        name, phone, updatedAt: serverTimestamp()
      });
      profile = { ...profile, name, phone };
      setSession({ ...getSession(), name, email: user.email, phone });
      try {
        await updateProfile(user, { displayName: name });
        showMessage(message, "Account information saved.", "success");
      } catch (error) {
        console.error("The profile was saved, but Firebase display name sync failed:", error);
        showMessage(message, "Your SkillConnect profile was saved, but the Firebase display name could not be synchronized.", "error");
      }
    } catch (error) {
      console.error("Could not save customer account settings:", error);
      showMessage(message, error.message || "Account information could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });

  await initializePreferences(user.uid, "Customer", {
    bookingConfirmations: true,
    bookingStatusUpdates: true,
    quotationNotifications: true,
    paymentNotifications: true,
    reviewReminders: true,
    generalAnnouncements: true
  });
  await initializeAddresses(user.uid);
  await initializeAccountManagement(user);
}

async function initializeProvider(user, userProfile, provider) {
  const businessForm = document.getElementById("businessForm");
  const businessMessage = document.getElementById("businessMessage");
  const fillBusinessForm = () => {
    businessForm.elements.business.value = provider.business || provider.name || "";
    businessForm.elements.phone.value = provider.phone || "";
    businessForm.elements.category.value = provider.category || provider.service || "";
    businessForm.elements.experience.value = provider.experience ?? "";
    businessForm.elements.city.value = provider.city || "";
    businessForm.elements.address.value = provider.address || "";
    businessForm.elements.description.value = provider.description || "";
  };
  fillBusinessForm();
  if (provider.approvalStatus === "approved") {
    businessForm.elements.experience.disabled = true;
    businessForm.elements.experience.title = "Approved provider experience can only be updated through the existing verification review process.";
  }
  initializeProfileReset(businessForm, fillBusinessForm);
  businessForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = businessForm.querySelector('button[type="submit"]');
    const fields = {
      business: businessForm.elements.business.value.trim(),
      phone: businessForm.elements.phone.value.trim(),
      category: businessForm.elements.category.value.trim(),
      city: businessForm.elements.city.value.trim(),
      address: businessForm.elements.address.value.trim(),
      description: businessForm.elements.description.value.trim()
    };
    const experience = businessForm.elements.experience.value;
    if (experience !== "" && (!Number.isFinite(Number(experience)) || Number(experience) < 0 || Number(experience) > 80)) {
      showMessage(businessMessage, "Years of experience must be between 0 and 80.", "error");
      return;
    }
    if (!fields.business || fields.business.length > 120
      || fields.phone.length > 30 || fields.category.length > 100
      || fields.city.length > 100 || fields.address.length > 300
      || fields.description.length > 1500) {
      showMessage(businessMessage, "Review the business information and field length limits.", "error");
      return;
    }
    if (provider.approvalStatus !== "approved" && experience !== "") fields.experience = Number(experience);
    button.disabled = true;
    showMessage(businessMessage, "");
    try {
      await updateOwnProvider(user.uid, fields);
      provider = { ...provider, ...fields };
      setSession({ ...getSession(), name: fields.business });
      showMessage(businessMessage, "Business information saved to your provider profile.", "success");
    } catch (error) {
      console.error("Could not save provider business settings:", error);
      showMessage(businessMessage, error.message || "Business information could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });

  const workingDays = [...new Set((provider.availability || [])
    .map(item => typeof item === "string" ? "" : item?.day)
    .filter(Boolean))];
  document.getElementById("workingDays").textContent = workingDays.join(", ") || "No recurring time slots configured";
  document.getElementById("workingHolidays").textContent =
    (provider.availabilityHolidays || []).join(", ") || "None configured";

  await initializePreferences(user.uid, "Service Provider", {
    newBookingRequests: true,
    bookingConfirmations: true,
    bookingCancellations: true,
    newQuotations: true,
    customerMessages: true,
    customerReviews: true,
    paymentUpdates: true,
    generalAnnouncements: true
  });
  await initializeProviderPayout(user, provider);
  initializeProviderSecurity(user, userProfile, provider);
  await initializeAccountManagement(user);
}

async function initializePreferences(uid, accountRole, defaults) {
  const collectionName = accountRole === "Customer" ? "userSettings" : "providerSettings";
  const preferencesRef = doc(db, collectionName, uid);
  const snapshot = await getDoc(preferencesRef);
  const preferences = snapshot.data()?.notificationPreferences || {};
  const form = document.getElementById("preferencesForm");
  const message = document.getElementById("preferencesMessage");
  const switches = [...form.querySelectorAll("[data-preference]")];
  for (const input of switches) {
    input.checked = preferences[input.dataset.preference] !== false;
  }
  form.addEventListener("reset", () => setTimeout(() => {
    for (const input of switches) input.checked = preferences[input.dataset.preference] !== false;
  }, 0));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const nextPreferences = Object.fromEntries(switches.map(input => [
      input.dataset.preference,
      input.checked
    ]));
    const data = {
      uid,
      notificationPreferences: { ...defaults, ...preferences, ...nextPreferences },
      updatedAt: serverTimestamp(),
      ...(!snapshot.exists() ? { createdAt: serverTimestamp() } : {})
    };
    button.disabled = true;
    showMessage(message, "");
    try {
      await setDoc(preferencesRef, data, { merge: true });
      Object.assign(preferences, nextPreferences);
      showMessage(message, "Notification preferences saved.", "success");
    } catch (error) {
      console.error("Could not save notification preferences:", error);
      showMessage(message, error.message || "Notification preferences could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });
}

async function initializeAddresses(uid) {
  const form = document.getElementById("addressForm");
  const list = document.getElementById("addressList");
  const message = document.getElementById("addressMessage");
  const cancelEdit = document.getElementById("cancelAddressEdit");
  const collectionPath = collection(db, "customerAddresses", uid, "items");
  let addresses = [];

  function resetAddressForm() {
    form.reset();
    form.elements.id.value = "";
    form.querySelector('button[type="submit"]').textContent = "Add address";
    cancelEdit.hidden = true;
  }

  function renderAddresses() {
    if (!addresses.length) {
      list.innerHTML = '<div class="settings-empty">No saved addresses yet. Add one above.</div>';
      return;
    }
    list.innerHTML = addresses.map(address => {
      const parts = [address.fullAddress, address.city, address.state, address.postalCode,
        address.landmark ? `Near ${address.landmark}` : ""].filter(Boolean);
      return `<article class="settings-address-row">
        <div class="settings-address-copy"><strong>${escapeHtml(address.label || "Saved address")}${address.isDefault ? '<span class="badge badge-success">Default</span>' : ""}</strong><p>${escapeHtml(parts.join(", "))}</p></div>
        <div class="settings-row-actions">
          ${address.isDefault ? "" : `<button class="btn btn-sm btn-outline" type="button" data-default-address="${escapeHtml(address.id)}">Make default</button>`}
          <button class="btn btn-sm btn-outline" type="button" data-edit-address="${escapeHtml(address.id)}">Edit</button>
          <button class="btn btn-sm btn-danger" type="button" data-delete-address="${escapeHtml(address.id)}">Delete</button>
        </div>
      </article>`;
    }).join("");
  }

  async function refreshAddresses() {
    const result = await getDocs(collectionPath);
    addresses = result.docs.map(item => ({ ...item.data(), id: item.id }))
      .sort((left, right) => Number(right.isDefault) - Number(left.isDefault)
        || String(left.label || "").localeCompare(String(right.label || "")));
    renderAddresses();
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const addressId = String(values.get("id") || "");
    const item = {
      label: String(values.get("label") || "").trim(),
      fullAddress: String(values.get("fullAddress") || "").trim(),
      city: String(values.get("city") || "").trim(),
      state: String(values.get("state") || "").trim(),
      postalCode: String(values.get("postalCode") || "").trim(),
      landmark: String(values.get("landmark") || "").trim(),
      isDefault: form.elements.isDefault.checked
    };
    if (addresses.length >= 25 && !addressId) {
      showMessage(message, "You can save up to 25 addresses.", "error");
      return;
    }
    if (Object.entries(item).some(([field, value]) => field !== "isDefault" && field !== "landmark"
      && (!value || value.length > ({
        label: 40, fullAddress: 400, city: 100, state: 100, postalCode: 20
      })[field]))) {
      showMessage(message, "Complete the required address fields within their length limits.", "error");
      return;
    }
    if (item.landmark.length > 160) {
      showMessage(message, "The landmark must be 160 characters or fewer.", "error");
      return;
    }
    button.disabled = true;
    showMessage(message, "");
    try {
      const existing = addresses.find(address => address.id === addressId);
      const addressRef = addressId
        ? doc(db, "customerAddresses", uid, "items", addressId)
        : doc(collectionPath);
      const batch = writeBatch(db);
      if (item.isDefault) {
        addresses.filter(address => address.id !== addressId && address.isDefault).forEach(address => {
          batch.update(doc(db, "customerAddresses", uid, "items", address.id), {
            isDefault: false,
            updatedAt: serverTimestamp()
          });
        });
      }
      batch.set(addressRef, {
        ...item,
        ...(existing ? { createdAt: existing.createdAt } : { createdAt: serverTimestamp() }),
        updatedAt: serverTimestamp()
      });
      await batch.commit();
      resetAddressForm();
      await refreshAddresses();
      showMessage(message, addressId ? "Address updated." : "Address added.", "success");
    } catch (error) {
      console.error("Could not save customer address:", error);
      showMessage(message, error.message || "Address could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });

  cancelEdit.addEventListener("click", resetAddressForm);
  list.addEventListener("click", async event => {
    const edit = event.target.closest("[data-edit-address]");
    const remove = event.target.closest("[data-delete-address]");
    const makeDefault = event.target.closest("[data-default-address]");
    if (edit) {
      const address = addresses.find(item => item.id === edit.dataset.editAddress);
      if (!address) return;
      for (const field of ["id", "label", "fullAddress", "city", "state", "postalCode", "landmark"]) {
        form.elements[field].value = field === "id" ? address.id : address[field] || "";
      }
      form.elements.isDefault.checked = address.isDefault === true;
      form.querySelector('button[type="submit"]').textContent = "Save address";
      cancelEdit.hidden = false;
      form.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (remove) {
      const address = addresses.find(item => item.id === remove.dataset.deleteAddress);
      if (!address || !window.confirm(`Delete the ${address.label || "saved"} address?`)) return;
      remove.disabled = true;
      try {
        await deleteDoc(doc(db, "customerAddresses", uid, "items", address.id));
        await refreshAddresses();
        showMessage(message, "Address deleted.", "success");
      } catch (error) {
        console.error("Could not delete customer address:", error);
        showMessage(message, error.message || "Address could not be deleted.", "error");
        remove.disabled = false;
      }
      return;
    }
    if (makeDefault) {
      const selected = addresses.find(item => item.id === makeDefault.dataset.defaultAddress);
      if (!selected) return;
      makeDefault.disabled = true;
      try {
        const batch = writeBatch(db);
        addresses.forEach(address => {
          if (address.isDefault !== (address.id === selected.id)) {
            batch.update(doc(db, "customerAddresses", uid, "items", address.id), {
              isDefault: address.id === selected.id,
              updatedAt: serverTimestamp()
            });
          }
        });
        await batch.commit();
        await refreshAddresses();
        showMessage(message, "Default address updated.", "success");
      } catch (error) {
        console.error("Could not update the default customer address:", error);
        showMessage(message, error.message || "Default address could not be changed.", "error");
        makeDefault.disabled = false;
      }
    }
  });

  try {
    await refreshAddresses();
  } catch (error) {
    console.error("Could not load customer addresses:", error);
    list.innerHTML = '<div class="settings-empty">Saved addresses could not be loaded. Check your account permissions and retry.</div>';
  }
}

async function initializeAccountManagement(user) {
  const createdAt = user.metadata?.creationTime || user.metadata?.createdAt;
  document.getElementById("accountCreated").textContent = formatDate(createdAt, "Not available");
  const statusElement = document.getElementById("accountStatus");
  if (statusElement) {
    const snapshot = await getDoc(doc(db, "users", user.uid));
    statusElement.textContent = String(snapshot.data()?.accountStatus || "Active");
  }

  const requestButton = document.getElementById("requestDeletion");
  if (!requestButton) return;
  const dialog = document.getElementById("deletionDialog");
  const info = document.getElementById("deletionMessage");
  const dialogMessage = document.getElementById("deletionDialogMessage");
  const confirmButton = document.getElementById("confirmDeletion");
  const status = await apiRequest("/api/account-deletion-requests", { method: "GET" });
  renderDeletionStatus(status.request, role === "Service Provider");
  requestButton.disabled = status.request?.status === "PENDING" || status.request?.status === "APPROVED";
  requestButton.textContent = requestButton.disabled ? "Request already submitted" : "Request account deletion";
  requestButton.addEventListener("click", () => {
    showMessage(dialogMessage, "");
    dialog.showModal();
  });
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
  confirmButton.addEventListener("click", async () => {
    confirmButton.disabled = true;
    showMessage(dialogMessage, "");
    try {
      const result = await apiRequest("/api/account-deletion-requests", {
        method: "POST",
        body: JSON.stringify({ reason: document.getElementById("deletionReason").value.trim() })
      });
      renderDeletionStatus(result.request, role === "Service Provider");
      requestButton.disabled = true;
      requestButton.textContent = "Request already submitted";
      showMessage(info, "Your account-deletion request was submitted for administrator review.", "success");
      dialog.close();
    } catch (error) {
      showMessage(dialogMessage, error.message || "The request could not be submitted.", "error");
    } finally {
      confirmButton.disabled = false;
    }
  });
}

function renderDeletionStatus(request, isProvider) {
  const statusElement = document.getElementById("deletionStatus");
  if (statusElement) statusElement.textContent = request?.status || "None";
  const message = document.getElementById("deletionMessage");
  if (request?.status === "PENDING") {
    showMessage(message, `Request submitted ${formatDate(request.requestedAt)}. It is awaiting administrator review.`);
  } else if (request?.status === "APPROVED") {
    showMessage(message, "Your request was reviewed. SkillConnect will contact you about the next steps; your account and records have not been deleted.");
  } else if (request?.status === "REJECTED") {
    showMessage(message, `The request was not approved.${request.adminNote ? ` ${request.adminNote}` : ""}`, "error");
  } else {
    showMessage(message, "");
  }
  if (isProvider && request?.status === "APPROVED") {
    const notice = document.createElement("p");
    notice.className = "settings-note";
    notice.textContent = "Your provider account remains available until the request is processed through the support workflow.";
    message?.insertAdjacentElement("afterend", notice);
  }
}

async function initializeProviderPayout(user, provider) {
  const method = document.getElementById("payoutMethod");
  const form = document.getElementById("payoutForm");
  const message = document.getElementById("payoutMessage");
  const saveButton = document.getElementById("savePayout");
  const fields = {
    upi: document.getElementById("payoutUpiId"),
    accountName: document.getElementById("payoutAccountName"),
    accountNumber: document.getElementById("payoutAccountNumber"),
    ifsc: document.getElementById("payoutIfsc")
  };
  const payoutRef = doc(db, "providerPayoutSettings", user.uid);
  const payoutSnapshot = await getDoc(payoutRef);
  let payout = payoutSnapshot.exists() ? payoutSnapshot.data() : null;
  const approved = provider.approvalStatus === "approved" && provider.verificationStatus === "verified";
  if (!approved) {
    method.disabled = true;
    saveButton.disabled = true;
    showMessage(message, "Payout details can be changed after provider verification is complete.");
  }

  function renderPayout() {
    document.getElementById("savedPayoutMethod").textContent = payout?.paymentMethod || "Not configured";
    document.getElementById("savedPayoutDetails").textContent = payout?.paymentMethod === "UPI"
      ? payout.upiId || "Not configured"
      : payout?.paymentMethod === "BANK"
        ? `${payout.accountName || "Account holder"} · ending ${String(payout.accountNumber || "").slice(-4)} · ${payout.ifsc || "IFSC unavailable"}`
        : "Not configured";
    const isBank = method.value === "BANK";
    document.getElementById("payoutUpiFields").hidden = isBank;
    document.getElementById("payoutAccountNameField").hidden = !isBank;
    document.getElementById("payoutAccountNumberField").hidden = !isBank;
    document.getElementById("payoutIfscField").hidden = !isBank;
    fields.upi.required = !isBank;
    fields.accountName.required = isBank;
    fields.accountNumber.required = isBank
      && !(payout?.paymentMethod === "BANK" && payout.accountNumber);
    fields.ifsc.required = isBank;
  }

  if (payout) {
    method.value = payout.paymentMethod;
    fields.upi.value = payout.paymentMethod === "UPI" ? payout.upiId || "" : "";
    fields.accountName.value = payout.accountName || "";
    fields.ifsc.value = payout.ifsc || "";
    fields.accountNumber.value = "";
  }
  renderPayout();
  method.addEventListener("change", () => {
    if (method.value === "UPI") fields.upi.value = payout?.paymentMethod === "UPI" ? payout.upiId || "" : "";
    else {
      fields.accountName.value = payout?.paymentMethod === "BANK" ? payout.accountName || "" : "";
      fields.ifsc.value = payout?.paymentMethod === "BANK" ? payout.ifsc || "" : "";
      fields.accountNumber.value = "";
    }
    renderPayout();
  });
  form.addEventListener("reset", () => setTimeout(() => {
    method.value = payout?.paymentMethod || "UPI";
    fields.upi.value = payout?.paymentMethod === "UPI" ? payout.upiId || "" : "";
    fields.accountName.value = payout?.accountName || "";
    fields.ifsc.value = payout?.ifsc || "";
    fields.accountNumber.value = "";
    renderPayout();
  }, 0));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!approved) return;
    const paymentMethod = method.value;
    let data;
    if (paymentMethod === "UPI") {
      const upiId = fields.upi.value.trim();
      if (!/^[\w.-]{2,100}@[A-Za-z0-9.-]{2,50}$/.test(upiId)) {
        showMessage(message, "Enter a valid UPI ID.", "error");
        return;
      }
      data = { providerId: user.uid, paymentMethod, upiId, updatedAt: serverTimestamp() };
    } else {
      const accountName = fields.accountName.value.trim();
      const accountNumber = fields.accountNumber.value.replace(/\s/g, "")
        || (payout?.paymentMethod === "BANK" ? payout.accountNumber : "");
      const ifsc = fields.ifsc.value.trim().toUpperCase();
      if (accountName.length < 2 || accountName.length > 100
        || !/^\d{6,34}$/.test(accountNumber)
        || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
        showMessage(message, "Enter a valid account name, account number, and IFSC.", "error");
        return;
      }
      data = { providerId: user.uid, paymentMethod, accountName, accountNumber, ifsc, updatedAt: serverTimestamp() };
    }
    saveButton.disabled = true;
    showMessage(message, "");
    try {
      await setDoc(payoutRef, data);
      payout = { ...data, updatedAt: new Date() };
      fields.accountNumber.value = "";
      renderPayout();
      showMessage(message, "Payout details saved. The saved account number is masked.", "success");
    } catch (error) {
      console.error("Could not update provider payout settings:", error);
      showMessage(message, error.message || "Payout details could not be saved.", "error");
    } finally {
      saveButton.disabled = !approved;
    }
  });
}

function initializeProviderSecurity(user, userProfile, provider) {
  const accountStatus = String(provider.accountStatus || userProfile.accountStatus || "Active");
  const verificationStatus = provider.verificationStatus === "verified"
    && provider.approvalStatus === "approved" ? "Verified"
    : provider.verificationStatus === "rejected" || provider.approvalStatus === "rejected"
      ? "Rejected"
      : provider.verificationStatus === "under_review" || provider.approvalStatus === "pending"
        ? "Pending Verification"
        : provider.verificationStatus || "Not Submitted";
  document.getElementById("providerAccountStatus").textContent = accountStatus;
  document.getElementById("providerVerificationStatus").textContent = verificationStatus;
  document.getElementById("providerEmail").textContent = user.email || userProfile.email || "Not available";
  document.getElementById("lastSignIn").textContent = formatDate(user.metadata?.lastSignInTime);
  document.getElementById("accountCreated").textContent =
    formatDate(user.metadata?.creationTime || userProfile.createdAt);
}

async function apiRequest(path, options = {}) {
  if (!auth.currentUser) throw new Error("Sign in again before changing settings.");
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${await auth.currentUser.getIdToken()}`);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${PAYMENT_API_BASE_URL.replace(/\/+$/, "")}${path}`, {
    ...options,
    headers
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(result?.error?.message || `The settings request failed (${response.status}).`);
  }
  return result || {};
}

async function initializeAdministrator(user, initialProfile) {
  let profile = initialProfile;
  const profileForm = document.getElementById("adminProfileForm");
  profileForm.elements.name.value = profile.name || profile.fullName || user.displayName || "";
  profileForm.elements.email.value = user.email || profile.email || "";
  profileForm.addEventListener("reset", () => setTimeout(() => {
    profileForm.elements.name.value = profile.name || profile.fullName || user.displayName || "";
    profileForm.elements.email.value = user.email || profile.email || "";
  }, 0));
  profileForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = profileForm.querySelector('button[type="submit"]');
    const name = profileForm.elements.name.value.trim();
    const message = document.getElementById("adminProfileMessage");
    if (!name || name.length > 120) {
      showMessage(message, "Enter a valid administrator name.", "error");
      return;
    }
    button.disabled = true;
    try {
      await updateDoc(doc(db, "users", user.uid), { name, updatedAt: serverTimestamp() });
      profile = { ...profile, name };
      setSession({ ...getSession(), name });
      try {
        await updateProfile(user, { displayName: name });
        showMessage(message, "Administrator profile saved.", "success");
      } catch (error) {
        console.error("Admin profile saved, but Firebase display name synchronization failed:", error);
        showMessage(message, "The SkillConnect profile was saved, but the Firebase display name could not be synchronized.", "error");
      }
    } catch (error) {
      console.error("Could not update administrator profile:", error);
      showMessage(message, error.message || "Administrator profile could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });

  const initial = await apiRequest("/api/admin/settings");
  const generalForm = document.getElementById("platformForm");
  generalForm.elements.websiteName.value = initial.general?.websiteName || "SkillConnect";
  generalForm.elements.websiteDescription.value = initial.general?.websiteDescription || "";
  generalForm.elements.supportEmail.value = initial.general?.supportEmail || "";
  generalForm.elements.supportPhone.value = initial.general?.supportPhone || "";
  generalForm.addEventListener("reset", () => setTimeout(() => {
    generalForm.elements.websiteName.value = initial.general?.websiteName || "SkillConnect";
    generalForm.elements.websiteDescription.value = initial.general?.websiteDescription || "";
    generalForm.elements.supportEmail.value = initial.general?.supportEmail || "";
    generalForm.elements.supportPhone.value = initial.general?.supportPhone || "";
  }, 0));
  generalForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = generalForm.querySelector('button[type="submit"]');
    const message = document.getElementById("platformMessage");
    button.disabled = true;
    try {
      const general = {
        websiteName: generalForm.elements.websiteName.value.trim(),
        websiteDescription: generalForm.elements.websiteDescription.value.trim(),
        supportEmail: generalForm.elements.supportEmail.value.trim(),
        supportPhone: generalForm.elements.supportPhone.value.trim()
      };
      const result = await apiRequest("/api/admin/settings/general", {
        method: "PUT",
        body: JSON.stringify(general)
      });
      Object.assign(initial.general, result.general);
      showMessage(message, "Platform configuration saved and recorded in the admin audit log.", "success");
    } catch (error) {
      showMessage(message, error.message || "Platform configuration could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });

  initializeCommissionForm(initial.commission);
  await initializeAnnouncements();
  await initializeAdminDeletionRequests();
  await initializeAuditLog();
}

function initializeCommissionForm(commission) {
  const form = document.getElementById("commissionForm");
  const policy = commission?.scheduled || commission?.effectivePolicy || commission?.current || null;
  if (policy) {
    form.elements.defaultPercentage.value = policy.defaultPercentage;
    form.elements.active.checked = policy.active === true;
    form.elements.effectiveAt.value = toLocalDateTime(policy.effectiveAt);
  } else {
    form.elements.defaultPercentage.value = "";
    form.elements.active.checked = true;
    form.elements.effectiveAt.value = toLocalDateTime(new Date());
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const message = document.getElementById("commissionMessage");
    const defaultPercentage = Number(form.elements.defaultPercentage.value);
    const effectiveDate = new Date(form.elements.effectiveAt.value);
    if (!Number.isFinite(defaultPercentage) || defaultPercentage < 0 || defaultPercentage > 100
      || Number(defaultPercentage.toFixed(2)) !== defaultPercentage
      || Number.isNaN(effectiveDate.getTime())) {
      showMessage(message, "Enter a commission from 0 to 100 (up to two decimal places) and a valid effective date.", "error");
      return;
    }
    button.disabled = true;
    try {
      const result = await apiRequest("/api/admin/settings/commission", {
        method: "PUT",
        body: JSON.stringify({
          defaultPercentage,
          active: form.elements.active.checked,
          effectiveAt: effectiveDate.toISOString()
        })
      });
      showMessage(message, result.scheduled
        ? "Commission policy scheduled. Existing commission and payout records were not changed."
        : "Commission policy is now effective for new paid bookings. Existing records were not changed.", "success");
    } catch (error) {
      showMessage(message, error.message || "Commission policy could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });
}

function toLocalDateTime(value) {
  const date = value instanceof Date ? value : new Date(value || "");
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

async function initializeAnnouncements() {
  const form = document.getElementById("announcementForm");
  const list = document.getElementById("announcementList");
  const message = document.getElementById("announcementMessageStatus");
  const cancel = document.getElementById("cancelAnnouncementEdit");
  let announcements = [];
  function reset() {
    form.reset();
    form.elements.id.value = "";
    form.elements.visible.checked = true;
    form.querySelector('button[type="submit"]').textContent = "Publish announcement";
    cancel.hidden = true;
  }
  function render() {
    list.innerHTML = announcements.length ? announcements.map(item => `
      <article class="settings-announcement-row">
        <div class="settings-announcement-copy"><strong>${escapeHtml(item.title)} <span class="badge ${item.visible ? "badge-success" : "badge-warning"}">${item.visible ? "Visible" : "Hidden"}</span></strong>
          <p>${escapeHtml(item.message)}</p><p><small>From ${escapeHtml(formatDate(item.startsAt, "Immediately"))}${item.endsAt ? ` · until ${escapeHtml(formatDate(item.endsAt))}` : ""}</small></p></div>
        <div class="settings-row-actions"><button class="btn btn-sm btn-outline" type="button" data-edit-announcement="${escapeHtml(item.id)}">Edit</button><button class="btn btn-sm btn-outline" type="button" data-toggle-announcement="${escapeHtml(item.id)}">${item.visible ? "Hide" : "Publish"}</button></div>
      </article>`).join("") : '<div class="settings-empty">No announcements have been created.</div>';
  }
  async function refresh() {
    const result = await apiRequest("/api/admin/announcements");
    announcements = result.announcements || [];
    render();
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const id = form.elements.id.value;
    const startsAt = form.elements.startsAt.value ? new Date(form.elements.startsAt.value) : null;
    const endsAt = form.elements.endsAt.value ? new Date(form.elements.endsAt.value) : null;
    if (startsAt && Number.isNaN(startsAt.getTime()) || endsAt && Number.isNaN(endsAt.getTime())
      || startsAt && endsAt && endsAt <= startsAt) {
      showMessage(message, "Choose valid announcement dates; the end must be after the start.", "error");
      return;
    }
    button.disabled = true;
    try {
      const body = {
        title: form.elements.title.value.trim(),
        message: form.elements.message.value.trim(),
        visible: form.elements.visible.checked,
        startsAt: startsAt?.toISOString() || null,
        endsAt: endsAt?.toISOString() || null
      };
      const result = await apiRequest(id ? `/api/admin/announcements/${encodeURIComponent(id)}` : "/api/admin/announcements", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(body)
      });
      if (id) {
        announcements = announcements.map(item => item.id === id ? result.announcement : item);
      } else {
        announcements = [result.announcement, ...announcements];
      }
      render();
      reset();
      showMessage(message, "Announcement saved and recorded in the admin audit log.", "success");
    } catch (error) {
      showMessage(message, error.message || "Announcement could not be saved.", "error");
    } finally {
      button.disabled = false;
    }
  });
  cancel.addEventListener("click", reset);
  list.addEventListener("click", async event => {
    const edit = event.target.closest("[data-edit-announcement]");
    const toggle = event.target.closest("[data-toggle-announcement]");
    if (edit) {
      const item = announcements.find(row => row.id === edit.dataset.editAnnouncement);
      if (!item) return;
      form.elements.id.value = item.id;
      form.elements.title.value = item.title || "";
      form.elements.message.value = item.message || "";
      form.elements.visible.checked = item.visible === true;
      form.elements.startsAt.value = toLocalDateTime(item.startsAt);
      form.elements.endsAt.value = toLocalDateTime(item.endsAt);
      form.querySelector('button[type="submit"]').textContent = "Save announcement";
      cancel.hidden = false;
      form.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!toggle) return;
    toggle.disabled = true;
    const item = announcements.find(row => row.id === toggle.dataset.toggleAnnouncement);
    if (!item) return;
    try {
      const result = await apiRequest(`/api/admin/announcements/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ visible: !item.visible })
      });
      announcements = announcements.map(row => row.id === item.id ? result.announcement : row);
      render();
      showMessage(message, `Announcement ${result.announcement.visible ? "published" : "hidden"}.`, "success");
    } catch (error) {
      showMessage(message, error.message || "Announcement visibility could not be changed.", "error");
      toggle.disabled = false;
    }
  });
  try {
    await refresh();
  } catch (error) {
    console.error("Could not load admin announcements:", error);
    list.innerHTML = '<div class="settings-empty">Announcements could not be loaded.</div>';
    showMessage(message, error.message || "Announcements could not be loaded.", "error");
  }
}

async function initializeAdminDeletionRequests() {
  const container = document.getElementById("deletionRequestList");
  const message = document.getElementById("deletionReviewMessage");
  async function refresh() {
    const result = await apiRequest("/api/admin/account-deletion-requests");
    const requests = result.requests || [];
    container.innerHTML = requests.length ? `<table><thead><tr><th>Request</th><th>Account</th><th>Requested</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead><tbody>${requests.map(item => `<tr>
      <td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.role || "Account")} · ${escapeHtml(item.uid)}</td><td>${escapeHtml(formatDate(item.requestedAt))}</td><td>${escapeHtml(item.reason || "—")}</td><td>${escapeHtml(item.status)}</td>
      <td>${item.status === "PENDING" ? `<button class="btn btn-sm btn-primary" type="button" data-review-deletion="${escapeHtml(item.uid)}" data-decision="APPROVED">Approve request</button> <button class="btn btn-sm btn-danger" type="button" data-review-deletion="${escapeHtml(item.uid)}" data-decision="REJECTED">Decline</button>` : "—"}</td></tr>`).join("")}</tbody></table>`
      : '<div class="settings-empty">No account-deletion requests are pending review.</div>';
  }
  container.addEventListener("click", async event => {
    const button = event.target.closest("[data-review-deletion]");
    if (!button) return;
    const decision = button.dataset.decision;
    if (!window.confirm(`${decision === "APPROVED" ? "Approve" : "Decline"} this account-deletion request? This does not delete the account or its records.`)) return;
    button.disabled = true;
    try {
      const result = await apiRequest(`/api/admin/account-deletion-requests/${encodeURIComponent(button.dataset.reviewDeletion)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: decision })
      });
      await refresh();
      showMessage(message, `Deletion request ${decision.toLowerCase()}. No account or financial records were deleted.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}`,
        result.notificationWarning ? "error" : "success");
    } catch (error) {
      showMessage(message, error.message || "The request could not be reviewed.", "error");
      button.disabled = false;
    }
  });
  try {
    await refresh();
  } catch (error) {
    console.error("Could not load account-deletion requests:", error);
    container.innerHTML = '<div class="settings-empty">Deletion requests could not be loaded.</div>';
    showMessage(message, error.message || "Deletion requests could not be loaded.", "error");
  }
}

async function initializeAuditLog() {
  const container = document.getElementById("auditLogList");
  const message = document.getElementById("auditMessage");
  try {
    const result = await apiRequest("/api/admin/audit-logs");
    const entries = result.entries || [];
    container.innerHTML = entries.length ? `<table><thead><tr><th>Time</th><th>Action</th><th>Record</th><th>Admin</th><th>Status</th></tr></thead><tbody>${entries.map(entry => `<tr>
      <td>${escapeHtml(formatDate(entry.createdAt))}</td><td>${escapeHtml(entry.action || "—")}</td><td>${escapeHtml(entry.recordType || "—")} · ${escapeHtml(entry.recordId || "—")}</td><td>${escapeHtml(entry.adminId || "—")}</td><td>${escapeHtml(entry.status || "SUCCESS")}</td></tr>`).join("")}</tbody></table>`
      : '<div class="settings-empty">No administrative setting actions have been recorded yet.</div>';
  } catch (error) {
    console.error("Could not load the admin audit log:", error);
    container.innerHTML = '<div class="settings-empty">Audit records could not be loaded.</div>';
    showMessage(message, error.message || "Audit records could not be loaded.", "error");
  }
}

