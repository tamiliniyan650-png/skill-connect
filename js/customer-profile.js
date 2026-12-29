import { getSession, initShell, setSession, toast, refreshIcons } from "./app.js";
import { requireAuth } from "./guards.js";
import { auth, db } from "./firebase-config.js";
import { compressImageToJpeg } from "./image-utils.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";
import { getProvider, providerImageUrl } from "./providers.js";
import { watchCustomerBookings } from "./booking.js";
import {
  collection, doc, getDoc, getDocs, query, updateDoc, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { updateEmail, updateProfile } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const session = requireAuth(["Customer"]);
if (session) await initializeProfile();

async function initializeProfile() {
  initShell("Customer");
  const pageError = document.getElementById("profileLoadError");
  function showPageError(message) {
    pageError.textContent = message;
    pageError.hidden = false;
  }
  await auth?.authStateReady();
  const user = auth?.currentUser;
  if (!user || user.uid !== session.uid || !db) {
    showPageError("Your sign-in could not be verified. Please sign in again.");
    return;
  }

  const dialog = document.getElementById("profileEditDialog");
  const editForm = document.getElementById("profileEditForm");
  const editError = document.getElementById("profileEditError");
  const avatarElements = [...document.querySelectorAll("[data-customer-avatar]")];
  const providerCache = new Map();
  let profile = null;
  let reviews = [];
  let showAllReviews = false;
  let avatarObjectUrl = "";

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0]?.slice(0, 2) || "SC")
      .toUpperCase();
  }

  function renderAvatar(imageUrl = "") {
    for (const element of avatarElements) {
      if (imageUrl) {
        const image = document.createElement("img");
        image.src = imageUrl;
        image.alt = "";
        image.addEventListener("error", () => {
          element.replaceChildren(document.createTextNode(initials(profile?.name || session.name)));
        }, { once: true });
        element.replaceChildren(image);
      } else {
        element.replaceChildren(document.createTextNode(initials(profile?.name || session.name)));
      }
    }
  }

  function dateText(value) {
    const date = value?.toDate
      ? value.toDate()
      : value instanceof Date
        ? value
        : /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))
          ? new Date(`${value}T00:00:00`)
          : new Date(value || "");
    if (Number.isNaN(date.getTime())) return "Date not provided";
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  }

  function dateOfBirthText(value) {
    if (!value) return "—";
    const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
    return Number.isNaN(date.getTime())
      ? String(value)
      : new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(date);
  }

  function displayValue(value) {
    return String(value ?? "").trim() || "—";
  }

  function updateRating() {
    const ratings = reviews
      .map(review => Number(review.rating))
      .filter(rating => Number.isFinite(rating) && rating >= 1 && rating <= 5);
    document.getElementById("customerRating").textContent = ratings.length
      ? (ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length).toFixed(1)
      : "—";
  }

  function renderProfile() {
    const name = displayValue(profile.name || profile.fullName || user.displayName);
    const email = displayValue(user.email || profile.email);
    const phone = displayValue(profile.phone);
    document.querySelector("[data-profile-name]").textContent = name;
    document.querySelector("[data-profile-email]").textContent = email;
    document.querySelector("[data-profile-phone]").textContent = phone;
    document.querySelectorAll("[data-user-name]").forEach(element => { element.textContent = name; });
    document.querySelectorAll("[data-info]").forEach(element => {
      const field = element.dataset.info;
      element.textContent = field === "email" ? email
        : field === "name" ? name
          : field === "dateOfBirth" ? dateOfBirthText(profile.dateOfBirth)
            : displayValue(profile[field]);
    });
    const status = String(profile.accountStatus || "");
    const statusElement = document.querySelector(".profile-account-status");
    statusElement.classList.toggle("is-active", status.toLowerCase() === "active");
    statusElement.lastChild.textContent = status
      ? ` ${status.charAt(0).toUpperCase()}${status.slice(1)} account`
      : " Account status unavailable";
    renderAvatar("");
    updateRating();
    refreshIcons();
  }

  function fillEditForm() {
    for (const field of ["name", "phone", "email", "dateOfBirth", "gender", "location", "address"]) {
      editForm.elements[field].value = field === "email"
        ? user.email || profile.email || ""
        : field === "name" ? profile.name || profile.fullName || user.displayName || ""
          : profile[field] || "";
    }
    const gender = editForm.elements.gender;
    if (gender.value && ![...gender.options].some(option => option.value === gender.value)) {
      gender.add(new Option(gender.value, gender.value, true, true));
    }
  }

  function openEditor() {
    fillEditForm();
    editError.hidden = true;
    dialog.showModal();
  }

  document.querySelectorAll("[data-edit-profile]").forEach(button => button.addEventListener("click", openEditor));
  document.querySelectorAll("[data-close-dialog]").forEach(button => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });

  document.getElementById("serviceSearchForm").addEventListener("submit", event => {
    event.preventDefault();
    const value = document.getElementById("serviceSearch").value.trim();
    const params = new URLSearchParams();
    if (value) params.set("query", value);
    window.location.href = `explore.html${params.toString() ? `?${params}` : ""}`;
  });

  document.getElementById("toggleReviews").addEventListener("click", () => {
    showAllReviews = !showAllReviews;
    renderReviews();
  });

  editForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = editForm.querySelector('button[type="submit"]');
    const formData = new FormData(editForm);
    const updates = {
      name: String(formData.get("name") || "").trim(),
      phone: String(formData.get("phone") || "").trim(),
      email: String(formData.get("email") || "").trim(),
      dateOfBirth: String(formData.get("dateOfBirth") || ""),
      gender: String(formData.get("gender") || ""),
      location: String(formData.get("location") || "").trim(),
      address: String(formData.get("address") || "").trim()
    };
    if (!updates.name || !updates.email) {
      editError.textContent = "Enter your name and a valid email address.";
      editError.hidden = false;
      return;
    }

    button.disabled = true;
    editError.hidden = true;
    try {
      if (updates.email !== user.email) await updateEmail(user, updates.email);
      if (updates.name !== user.displayName) await updateProfile(user, { displayName: updates.name });
      await updateDoc(doc(db, "users", user.uid), updates);
      profile = { ...profile, ...updates };
      setSession({ ...getSession(), name: updates.name, email: updates.email, phone: updates.phone, location: updates.location });
      renderProfile();
      dialog.close();
      toast("Your profile has been saved.", "success");
    } catch (error) {
      console.error("Could not save customer profile:", error);
      editError.textContent = error.code === "auth/requires-recent-login"
        ? "For security, sign in again before changing your email address."
        : error.message || "Your profile could not be saved. Please try again.";
      editError.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("changePhotoButton").addEventListener("click", () => {
    document.getElementById("profilePhotoInput").click();
  });
  document.getElementById("profilePhotoInput").addEventListener("change", async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const button = document.getElementById("changePhotoButton");
    button.disabled = true;
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        throw new Error("Choose a JPEG, PNG, or WebP profile photo.");
      }
      if (file.size > 10 * 1024 * 1024) throw new Error("Choose an image smaller than 10 MiB.");
      const image = await compressImageToJpeg(file, { maxDimension: 1200, targetBytes: 350 * 1024, maxBytes: 450 * 1024 });
      const token = await user.getIdToken();
      const endpoint = `${PAYMENT_API_BASE_URL.replace(/\/+$/, "")}/api/customer/profile-image`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
        body: image
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error?.message || `Photo upload failed (${response.status}).`);
      await loadUploadedAvatar(true);
      toast("Profile photo updated.", "success");
    } catch (error) {
      console.error("Could not upload customer profile photo:", error);
      toast(error.message || "Your profile photo could not be uploaded.", "error");
    } finally {
      input.value = "";
      button.disabled = false;
    }
  });

  async function loadUploadedAvatar(forceRefresh = false) {
    const token = await user.getIdToken(forceRefresh);
    const endpoint = `${PAYMENT_API_BASE_URL.replace(/\/+$/, "")}/api/customer/profile-image`;
    const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 404) {
      renderAvatar(user.photoURL || "");
      return;
    }
    if (!response.ok) throw new Error(`Profile photo could not be loaded (${response.status}).`);
    const blob = await response.blob();
    const nextUrl = URL.createObjectURL(blob);
    const previousUrl = avatarObjectUrl;
    avatarObjectUrl = nextUrl;
    renderAvatar(nextUrl);
    if (previousUrl) URL.revokeObjectURL(previousUrl);
  }

  async function loadProvider(providerId) {
    if (!providerId) return null;
    if (!providerCache.has(providerId)) {
      providerCache.set(providerId, getProvider(providerId).catch(error => {
        console.error("Could not load a provider for the customer profile:", error);
        return null;
      }));
    }
    return providerCache.get(providerId);
  }

  async function renderBookings(items) {
    document.getElementById("totalBookings").textContent = String(items.length);
    document.getElementById("pendingBookings").textContent = String(items.filter(item => item.status === "PENDING").length);
    document.getElementById("completedBookings").textContent = String(items.filter(item => item.status === "COMPLETED").length);
    const container = document.getElementById("customerRecentBookings");
    if (!items.length) {
      container.innerHTML = '<div class="profile-empty">No bookings yet. Your real service requests will appear here.</div>';
      return;
    }
    const recent = items.slice(0, 5);
    const providers = await Promise.all([...new Set(recent.map(item => item.providerId).filter(Boolean))].map(async id => [id, await loadProvider(id)]));
    const providerById = new Map(providers);
    container.innerHTML = recent.map(item => {
      const provider = providerById.get(item.providerId);
      const title = item.service || item.serviceName || item.category || item.requirements || item.providerName || "Service booking";
      const image = providerImageUrl(provider || { image: item.providerImage || "" });
      const status = String(item.status || "UNKNOWN");
      const statusClass = status.toLowerCase().replace(/[^a-z_]/g, "");
      const amount = Number(item.amount) > 0 ? money(item.amount) : "Awaiting quote";
      return `<a class="profile-booking-row" href="bookings.html">
        <span class="profile-service-thumb">${image ? `<img src="${escapeHtml(image)}" alt="">` : '<i data-lucide="wrench"></i>'}</span>
        <span class="profile-booking-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(item.providerName || provider?.name || "Provider")} · ${escapeHtml(dateText(item.date))}</span></span>
        <span class="profile-booking-meta"><strong>${escapeHtml(amount)}</strong><span class="profile-status ${statusClass}">${escapeHtml(status.replaceAll("_", " "))}</span></span>
      </a>`;
    }).join("");
    refreshIcons();
  }

  async function loadReviews() {
    try {
      const result = await getDocs(query(collection(db, "reviews"), where("customerId", "==", user.uid)));
      reviews = result.docs.map(snapshot => ({ ...snapshot.data(), id: snapshot.id }))
        .sort((left, right) => dateMillis(right.createdAt || right.reviewDate || right.reviewedAt || right.date)
          - dateMillis(left.createdAt || left.reviewDate || left.reviewedAt || left.date));
      updateRating();
      renderReviews();
    } catch (error) {
      console.error("Could not load customer reviews:", error);
      document.getElementById("customerReviews").innerHTML = '<div class="profile-empty">Your reviews could not be loaded.</div>';
    }
  }

  function dateMillis(value) {
    const date = value?.toDate ? value.toDate() : new Date(value || "");
    return Number.isNaN(date.getTime()) ? 0 : date.getTime();
  }

  async function renderReviews() {
    const container = document.getElementById("customerReviews");
    const toggle = document.getElementById("toggleReviews");
    if (!reviews.length) {
      container.innerHTML = '<div class="profile-empty">You have not shared a review yet.</div>';
      toggle.hidden = true;
      return;
    }
    toggle.hidden = reviews.length <= 3;
    toggle.innerHTML = `${showAllReviews ? "Show less" : "View all"} <i data-lucide="${showAllReviews ? "arrow-up" : "arrow-up-right"}"></i>`;
    const visibleReviews = showAllReviews ? reviews : reviews.slice(0, 3);
    const providers = await Promise.all([...new Set(visibleReviews.map(item => item.providerId || item.providerUid).filter(Boolean))]
      .map(async id => [id, await loadProvider(id)]));
    const providerById = new Map(providers);
    container.innerHTML = visibleReviews.map(review => {
      const provider = providerById.get(review.providerId || review.providerUid);
      const name = review.providerName || review.provider?.name || provider?.name || "Service provider";
      const category = review.category || review.providerCategory || review.service || review.serviceName || provider?.category || "";
      const image = providerImageUrl(provider || { image: review.providerImage || review.providerImageUrl || review.providerPhoto || "" });
      const rating = Number(review.rating ?? review.starRating);
      const stars = Number.isFinite(rating) && rating >= 1 && rating <= 5
        ? `<span class="profile-review-stars" aria-label="${rating} out of 5 stars">${"★".repeat(Math.round(rating))}${"☆".repeat(5 - Math.round(rating))}</span>`
        : "";
      const comment = review.review || review.reviewText || review.comment || review.text || review.feedback || "";
      const details = [category, dateText(review.createdAt || review.reviewDate || review.reviewedAt || review.date)]
        .filter(Boolean).join(" · ");
      return `<article class="profile-review-row">
        <span class="profile-provider-thumb">${image ? `<img src="${escapeHtml(image)}" alt="">` : '<i data-lucide="user-round"></i>'}</span>
        <div class="profile-review-copy">
          <div class="profile-review-provider"><strong>${escapeHtml(name)}</strong>${stars}</div>
          <span>${escapeHtml(details)}</span>
          ${comment ? `<p class="profile-review-text">${escapeHtml(comment)}</p>` : ""}
        </div>
      </article>`;
    }).join("");
    refreshIcons();
  }

  try {
    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (!profileSnapshot.exists()) throw new Error("Your SkillConnect customer profile could not be found.");
    profile = profileSnapshot.data();
    renderProfile();
    loadUploadedAvatar().catch(error => console.error("Could not load customer profile photo:", error));
    loadReviews();
  } catch (error) {
    console.error("Could not load customer profile:", error);
    showPageError(error.message || "Your profile could not be loaded. Please refresh the page.");
    document.getElementById("totalBookings").textContent = "—";
    document.getElementById("pendingBookings").textContent = "—";
    document.getElementById("completedBookings").textContent = "—";
  }

  const stopWatchingBookings = watchCustomerBookings(user.uid, renderBookings, error => {
    console.error("Could not load customer profile bookings:", error);
    document.getElementById("customerRecentBookings").innerHTML = '<div class="profile-empty">Your bookings could not be loaded. Refresh the page to try again.</div>';
    document.getElementById("totalBookings").textContent = "—";
    document.getElementById("pendingBookings").textContent = "—";
    document.getElementById("completedBookings").textContent = "—";
  });
  window.addEventListener("pagehide", () => {
    stopWatchingBookings();
    if (avatarObjectUrl) URL.revokeObjectURL(avatarObjectUrl);
  }, { once: true });
}
