import { auth, db } from "./firebase-config.js";
import { compressImageToJpeg } from "./image-utils.js";
import {
  getSession, initShell, money, refreshIcons, setSession, toast
} from "./app.js";
import { requireAuth } from "./guards.js";
import { getProvider, getVerificationRequest, providerImageUrl, updateOwnProvider } from "./providers.js";
import { watchProviderBookings } from "./booking.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";
import {
  collection, doc, getDoc, getDocs, onSnapshot, query, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const session = requireAuth(["Service Provider"]);
if (session) await initializeProfile();

async function initializeProfile() {
  initShell("Service Provider");
  const pageError = document.getElementById("providerProfileError");
  const photoStatus = document.getElementById("profilePhotoStatus");
  const dialog = document.getElementById("profileEditDialog");
  const editForm = document.getElementById("profileEditForm");
  const editError = document.getElementById("providerProfileEditError");
  let user;
  let provider;
  let userProfile;
  let verification;
  let reviews = [];
  let bookings = [];
  let commissions = [];
  let payouts = [];
  let transactions = [];
  let reviewsExpanded = false;
  let commissionsLoaded = false;
  let payoutsLoaded = false;
  let transactionsLoaded = false;
  let commissionsError = false;
  let payoutsError = false;
  let transactionsError = false;
  let avatarObjectUrl = "";
  const unsubscribers = [];

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
  const displayValue = value => String(value ?? "").trim() || "—";
  const dateValue = value => value?.toDate ? value.toDate() : value instanceof Date
    ? value
    : /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))
      ? new Date(`${value}T00:00:00`)
      : new Date(value || "");
  const dateText = value => {
    const date = dateValue(value);
    return Number.isNaN(date.getTime())
      ? "Date not provided"
      : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  };
  const dateMillis = value => {
    const date = dateValue(value);
    return Number.isNaN(date.getTime()) ? 0 : date.getTime();
  };
  const initials = name => {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0]?.slice(0, 2) || "SC")
      .toUpperCase();
  };
  const safeImageUrl = value => {
    const image = String(value || "").trim();
    return /^https:\/\//i.test(image)
      || /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]*={0,2}$/i.test(image)
      ? image
      : "";
  };
  const safeProjectLink = value => {
    try {
      const url = new URL(String(value || "").trim());
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };

  function showPageError(message) {
    pageError.textContent = message;
    pageError.hidden = false;
  }

  function renderAvatar(imageUrl = "") {
    const name = provider?.name || user?.displayName || session.name || "";
    document.querySelectorAll("[data-provider-avatar]").forEach(element => {
      if (imageUrl) {
        const image = document.createElement("img");
        image.src = imageUrl;
        image.alt = "";
        image.addEventListener("error", () => {
          element.replaceChildren(document.createTextNode(initials(name)));
        }, { once: true });
        element.replaceChildren(image);
      } else {
        element.replaceChildren(document.createTextNode(initials(name)));
      }
    });
  }

  function currentVerificationStatus() {
    const requestStatus = String(verification?.verificationStatus || "").toLowerCase();
    if (provider?.approvalStatus === "approved" && requestStatus === "verified") {
      return { label: "Verified", className: "is-verified" };
    }
    if (["rejected", "resubmission_required"].includes(requestStatus)) {
      return { label: "Rejected", className: "is-rejected" };
    }
    if (provider?.approvalStatus === "rejected") {
      return { label: "Rejected", className: "is-rejected" };
    }
    if (["pending", "under_review"].includes(requestStatus)) {
      return { label: "Pending Verification", className: "is-pending" };
    }
    if (requestStatus === "verified") {
      return { label: "Pending Verification", className: "is-pending" };
    }
    return { label: "Not Submitted", className: "is-pending" };
  }

  function renderProfile() {
    const businessDetails = verification?.businessDetails || {};
    const personalDetails = verification?.personalDetails || {};
    const fullName = provider.name || personalDetails.fullName || userProfile?.name || user.displayName;
    const businessName = businessDetails.businessName || provider.business || "Independent provider";
    const category = provider.category || provider.service || businessDetails.category;
    const location = provider.location || provider.city || userProfile?.location || businessDetails.city;
    const phone = provider.phone || userProfile?.phone || personalDetails.mobile;
    const address = userProfile?.address || provider.address || businessDetails.address;
    const experience = provider.experience ?? businessDetails.yearsExperience;
    const verificationStatus = currentVerificationStatus();
    const accountStatus = String(provider.accountStatus || userProfile?.accountStatus
      || (provider.active === true ? "Active" : provider.active === false ? "Inactive" : "")).trim();
    const isActive = accountStatus.toLowerCase() === "active";
    const accountStatusElement = document.getElementById("providerAccountStatus");

    document.querySelector("[data-profile-name]").textContent = displayValue(fullName);
    document.querySelector("[data-profile-business]").textContent = displayValue(businessName);
    document.querySelector("[data-profile-category]").textContent = displayValue(category);
    document.querySelector("[data-profile-location]").textContent = displayValue(location);
    document.querySelector("[data-profile-email]").textContent = displayValue(user.email || provider.email || personalDetails.email);
    document.querySelector("[data-profile-phone]").textContent = displayValue(phone);
    document.querySelector("[data-profile-experience]").textContent = experience === null || experience === undefined || experience === ""
      ? "Experience not listed"
      : `${experience} years of experience`;
    document.querySelectorAll("[data-user-name]").forEach(element => {
      element.textContent = fullName || "Provider";
    });

    const info = {
      name: fullName,
      email: user.email || provider.email || personalDetails.email,
      phone,
      dateOfBirth: userProfile?.dateOfBirth || personalDetails.dateOfBirth,
      gender: userProfile?.gender || personalDetails.gender,
      location,
      address,
      accountType: userProfile?.accountType || provider.accountType
        || (businessDetails.businessName || (provider.business && provider.business !== provider.name
          && provider.business !== "Independent provider") ? "Business" : "Individual")
    };
    document.querySelectorAll("[data-info]").forEach(element => {
      const field = element.dataset.info;
      const value = info[field];
      if (field === "dateOfBirth" && value) {
        const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
        element.textContent = Number.isNaN(date.getTime())
          ? displayValue(value)
          : new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(date);
      } else {
        element.textContent = displayValue(value);
      }
    });
    document.querySelectorAll("[data-professional]").forEach(element => {
      const field = element.dataset.professional;
      const values = {
        category,
        experience: experience === null || experience === undefined || experience === ""
          ? "—"
          : `${experience} years`,
        skills: provider.skills || businessDetails.skills
          || (Array.isArray(businessDetails.services) ? businessDetails.services.join(", ") : ""),
        description: provider.description || businessDetails.description,
        previousWork: provider.previousWorkDescription
          || verification?.skillVerification?.experience?.previousWorkDescription,
        verification: verificationStatus.label
      };
      element.textContent = displayValue(values[field]);
    });

    accountStatusElement.classList.toggle("is-active", isActive);
    accountStatusElement.classList.toggle("is-inactive", !isActive);
    accountStatusElement.querySelector("[data-account-status]").textContent = accountStatus
      ? `${accountStatus.charAt(0).toUpperCase()}${accountStatus.slice(1)} account`
      : "Account status unavailable";
    const verificationBadge = document.getElementById("providerVerificationBadge");
    verificationBadge.className = `provider-verification-badge ${verificationStatus.className}`;
    verificationBadge.querySelector("[data-verification-status]").textContent = verificationStatus.label;

    const services = [
      ...(Array.isArray(provider.services) ? provider.services : []),
      ...(Array.isArray(businessDetails.services) ? businessDetails.services : []),
      ...(typeof provider.skills === "string" ? provider.skills.split(/[,;\n]+/) : [])
    ].map(value => String(value || "").trim()).filter(Boolean);
    if (!services.length && category && category !== "—") services.push(category);
    const uniqueServices = [...new Set(services)];
    document.getElementById("providerServicesOffered").innerHTML = uniqueServices.length
      ? uniqueServices.map(item => `<span class="provider-chip">${escapeHtml(item)}</span>`).join("")
      : '<span class="profile-loading">No services listed.</span>';

    const certificates = verification?.skillVerification?.certificates;
    const certificateNames = Array.isArray(certificates)
      ? certificates.map(item => typeof item === "string" ? item : item?.title || item?.name || item?.certificateName)
        .filter(value => typeof value === "string" && value.trim())
      : [];
    document.getElementById("providerCertificates").innerHTML = certificateNames
      .map(item => `<span class="provider-chip">${escapeHtml(item)}</span>`).join("");
    renderVerificationPortfolio();
    renderAvatar(safeImageUrl(providerImageUrl(provider) || user.photoURL));
    refreshIcons();
  }

  function renderVerificationPortfolio() {
    const container = document.getElementById("providerVerificationPortfolio");
    const grid = document.getElementById("providerVerificationPortfolioGrid");
    const projects = provider.portfolioProjects?.length
      ? provider.portfolioProjects
      : verification?.skillVerification?.portfolio || [];
    if (!Array.isArray(projects) || !projects.length) {
      container.hidden = true;
      return;
    }
    const files = Array.isArray(verification?.attachments?.portfolio)
      ? verification.attachments.portfolio
      : [];
    grid.innerHTML = projects.map((project, index) => {
      const image = safeImageUrl(files[index]?.dataUrl);
      const link = safeProjectLink(project.link);
      const category = project.category || provider.category || provider.service;
      return `<article class="provider-reference-project">
        ${image
          ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(project.title || "Portfolio project")}">`
          : '<span class="provider-project-evidence-placeholder"><i data-lucide="images"></i></span>'}
        <div class="provider-reference-project-copy">
          ${category ? `<span class="provider-chip">${escapeHtml(category)}</span>` : ""}
          <strong>${escapeHtml(project.title || "Portfolio project")}</strong>
          <p>${escapeHtml(project.description || "No project description provided.")}</p>
          ${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Open project link</a>` : ""}
        </div>
      </article>`;
    }).join("");
    container.hidden = false;
    refreshIcons();
  }

  function renderBookings() {
    const total = document.getElementById("providerTotalBookings");
    const pending = document.getElementById("providerPendingBookings");
    const completed = document.getElementById("providerCompletedBookings");
    total.textContent = String(bookings.length);
    pending.textContent = String(bookings.filter(item => item.status === "PENDING").length);
    completed.textContent = String(bookings.filter(item => item.status === "COMPLETED").length);
    const container = document.getElementById("providerRecentBookings");
    if (!bookings.length) {
      container.innerHTML = '<div class="profile-empty">No bookings yet. New customer requests will appear here.</div>';
      return;
    }
    container.innerHTML = bookings.slice(0, 5).map(booking => {
      const title = booking.service || booking.serviceName || booking.category
        || booking.requirements || "Service booking";
      const name = booking.customerName || "Customer";
      const image = safeImageUrl(booking.customerImage || booking.customerPhoto
        || booking.customerPhotoUrl || booking.customerAvatar || booking.customerProfileImage);
      const amount = Number(booking.amount) > 0 ? money(booking.amount) : "Awaiting quote";
      const status = String(booking.status || "UNKNOWN");
      const statusClass = status.toLowerCase().replace(/[^a-z_]/g, "");
      const avatar = image
        ? `<img src="${escapeHtml(image)}" alt="">`
        : `<span class="provider-initials">${escapeHtml(initials(name))}</span>`;
      return `<a class="profile-booking-row" href="appointments.html">
        <span class="profile-service-thumb provider-customer-avatar">${avatar}</span>
        <span class="profile-booking-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(name)} · ${escapeHtml(dateText(booking.date))}</span></span>
        <span class="profile-booking-meta"><strong>${escapeHtml(amount)}</strong><span class="profile-status ${statusClass}">${escapeHtml(status.replaceAll("_", " "))}</span></span>
      </a>`;
    }).join("");
    refreshIcons();
  }

  function renderRating() {
    const ratings = reviews.map(item => Number(item.rating ?? item.starRating))
      .filter(rating => Number.isFinite(rating) && rating >= 1 && rating <= 5);
    document.getElementById("providerAverageRating").textContent = ratings.length
      ? (ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length).toFixed(1)
      : "—";
  }

  function renderReviews() {
    const container = document.getElementById("providerReviewsList");
    const toggle = document.getElementById("toggleProviderReviews");
    renderRating();
    if (!reviews.length) {
      container.innerHTML = '<div class="profile-empty">No customer reviews have been recorded yet.</div>';
      toggle.hidden = true;
      return;
    }
    toggle.hidden = reviews.length <= 3;
    toggle.innerHTML = `${reviewsExpanded ? "Show less" : "View all"} <i data-lucide="${reviewsExpanded ? "arrow-up" : "arrow-up-right"}"></i>`;
    const visibleReviews = reviewsExpanded ? reviews : reviews.slice(0, 3);
    container.innerHTML = visibleReviews.map(review => {
      const name = review.customerName || review.reviewerName || review.customer?.name || "Customer";
      const image = safeImageUrl(review.customerImage || review.customerPhoto
        || review.customerPhotoUrl || review.customerAvatar || review.customerProfileImage);
      const rating = Number(review.rating ?? review.starRating);
      const stars = Number.isFinite(rating) && rating >= 1 && rating <= 5
        ? `<span class="profile-review-stars" aria-label="${rating} out of 5 stars">${"★".repeat(Math.round(rating))}${"☆".repeat(5 - Math.round(rating))}</span>`
        : "";
      const comment = review.review || review.reviewText || review.comment || review.text || review.feedback || "";
      const date = dateText(review.createdAt || review.reviewDate || review.reviewedAt || review.date);
      const avatar = image
        ? `<img src="${escapeHtml(image)}" alt="">`
        : `<span class="provider-initials">${escapeHtml(initials(name))}</span>`;
      return `<article class="profile-review-row">
        <span class="profile-provider-thumb provider-customer-avatar">${avatar}</span>
        <div class="profile-review-copy">
          <div class="profile-review-provider"><strong>${escapeHtml(name)}</strong>${stars}</div>
          <span>${escapeHtml(date)}</span>
          ${comment ? `<p class="profile-review-text">${escapeHtml(comment)}</p>` : ""}
        </div>
      </article>`;
    }).join("");
    refreshIcons();
  }

  function netEarnings(item) {
    return Math.max(0, Math.round((
      Number(item.providerEarnings ?? item.providerAmount ?? 0)
      - Number(item.providerEarningsReversal || 0)
    ) * 100) / 100);
  }

  function renderEarnings() {
    document.getElementById("providerTotalEarnings").textContent = commissionsError
      ? "Unavailable"
      : commissionsLoaded
        ? money(commissions.reduce((sum, item) => sum + netEarnings(item), 0))
        : "—";
    const activePayoutStatuses = ["REQUESTED", "APPROVED", "PROCESSING"];
    document.getElementById("providerPendingPayments").textContent = payoutsError
      ? "Unavailable"
      : payoutsLoaded
        ? money(payouts.filter(item => activePayoutStatuses.includes(item.status))
          .reduce((sum, item) => sum + Number(item.amount ?? item.totalAmount ?? 0), 0))
        : "—";
    document.getElementById("providerCompletedPayments").textContent = payoutsError
      ? "Unavailable"
      : payoutsLoaded
        ? money(payouts.filter(item => item.status === "PAID")
          .reduce((sum, item) => sum + Number(item.amount ?? item.totalAmount ?? 0), 0))
        : "—";

    const container = document.getElementById("providerRecentTransactions");
    if (!transactionsLoaded || !payoutsLoaded) return;
    const records = [
      ...transactions.map(item => ({
        id: item.id,
        label: item.bookingId ? `Booking ${item.bookingId}` : `Transaction ${item.id}`,
        date: item.paidAt || item.updatedAt || item.createdAt,
        amount: Number(item.providerEarnings ?? item.amount ?? 0),
        status: item.paymentStatus || item.status || "Recorded",
        type: item.paymentMethod || "Payment"
      })),
      ...payouts.map(item => ({
        id: item.id,
        label: item.payoutId || `Payout ${item.id}`,
        date: item.paidAt || item.payoutDate || item.createdAt,
        amount: Number(item.amount ?? item.totalAmount ?? 0),
        status: item.status || "Recorded",
        type: item.paymentMethod || "Payout"
      }))
    ].sort((left, right) => dateMillis(right.date) - dateMillis(left.date)).slice(0, 4);
    const loadNotes = [
      ...(transactionsError ? ["Transaction records are unavailable."] : []),
      ...(payoutsError ? ["Payout records are unavailable."] : [])
    ];
    if (!records.length) {
      container.innerHTML = loadNotes.length
        ? `<div class="profile-empty">${loadNotes.map(escapeHtml).join(" ")}</div>`
        : '<div class="profile-empty">No transaction or payout records yet.</div>';
      return;
    }
    container.innerHTML = records.map(item => `<div class="provider-transaction-row">
      <div class="provider-transaction-copy"><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.type)} · ${escapeHtml(dateText(item.date))}</span></div>
      <div class="provider-transaction-amount"><strong>${escapeHtml(money(item.amount))}</strong><span>${escapeHtml(String(item.status).replaceAll("_", " ").toLowerCase())}</span></div>
    </div>`).join("") + loadNotes.map(note => `<div class="profile-loading">${escapeHtml(note)}</div>`).join("");
  }

  function fillEditForm() {
    const businessDetails = verification?.businessDetails || {};
    editForm.elements.name.value = provider.name || user.displayName || "";
    editForm.elements.business.value = businessDetails.businessName || provider.business || "";
    editForm.elements.phone.value = provider.phone || userProfile?.phone
      || verification?.personalDetails?.mobile || "";
    editForm.elements.category.value = provider.category || provider.service || businessDetails.category || "";
    editForm.elements.location.value = provider.location || provider.city || userProfile?.location
      || businessDetails.city || "";
    editForm.elements.experience.value = provider.experience ?? businessDetails.yearsExperience ?? "";
    editForm.elements.experience.disabled = provider.approvalStatus === "approved";
    editForm.elements.skills.value = provider.skills || businessDetails.skills
      || (Array.isArray(businessDetails.services) ? businessDetails.services.join(", ") : "");
    editForm.elements.description.value = provider.description || businessDetails.description || "";
  }

  function openEditor(event) {
    if (event.currentTarget.tagName === "A") event.preventDefault();
    fillEditForm();
    editError.hidden = true;
    dialog.showModal();
  }

  document.querySelectorAll("[data-edit-profile]").forEach(button => {
    button.addEventListener("click", openEditor);
  });
  document.querySelectorAll("[data-close-dialog]").forEach(button => {
    button.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
  document.getElementById("toggleProviderReviews").addEventListener("click", () => {
    reviewsExpanded = !reviewsExpanded;
    renderReviews();
  });

  editForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = editForm.querySelector('button[type="submit"]');
    const updates = {
      name: editForm.elements.name.value.trim(),
      business: editForm.elements.business.value.trim(),
      phone: editForm.elements.phone.value.trim(),
      category: editForm.elements.category.value.trim(),
      location: editForm.elements.location.value.trim(),
      skills: editForm.elements.skills.value.trim(),
      description: editForm.elements.description.value.trim()
    };
    if (!updates.name) {
      editError.textContent = "Enter your full name before saving.";
      editError.hidden = false;
      return;
    }
    if (!editForm.elements.experience.disabled && editForm.elements.experience.value !== "") {
      const experience = Number(editForm.elements.experience.value);
      if (!Number.isInteger(experience) || experience < 0 || experience > 80) {
        editError.textContent = "Years of experience must be a whole number between 0 and 80.";
        editError.hidden = false;
        return;
      }
      updates.experience = experience;
    }
    button.disabled = true;
    editError.hidden = true;
    try {
      if (!auth.currentUser || auth.currentUser.uid !== user.uid) {
        throw new Error("Your signed-in account changed. Sign in again before editing this profile.");
      }
      await updateOwnProvider(user.uid, updates);
      provider = { ...provider, ...updates };
      setSession({ ...(getSession() || session), name: updates.name, phone: updates.phone });
      renderProfile();
      dialog.close();
      toast("Your provider profile has been saved.", "success");
    } catch (error) {
      console.error("Could not save provider profile:", error);
      editError.textContent = error.message || "Your profile could not be saved. Please try again.";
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
    photoStatus.textContent = "Uploading profile photo…";
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        throw new Error("Choose a JPEG, PNG, or WebP profile photo.");
      }
      if (file.size < 1 || file.size > 10 * 1024 * 1024) {
        throw new Error("Choose a non-empty image smaller than 10 MiB.");
      }
      const image = await compressImageToJpeg(file, {
        maxDimension: 1200,
        targetBytes: 350 * 1024,
        maxBytes: 450 * 1024
      });
      const baseUrl = String(PAYMENT_API_BASE_URL || "").trim().replace(/\/+$/, "");
      if (!baseUrl) throw new Error("The profile photo upload service is not configured.");
      if (!auth.currentUser || auth.currentUser.uid !== user.uid) {
        throw new Error("Your signed-in account changed. Sign in again before uploading a photo.");
      }
      const token = await user.getIdToken();
      const endpoint = `${baseUrl}/api/provider/profile-image`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
        body: image
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(result?.error?.message || `Photo upload failed (${response.status}).`);
      }
      await loadProviderAvatar(true);
      photoStatus.textContent = "Profile photo updated.";
      toast("Profile photo updated.", "success");
    } catch (error) {
      console.error("Could not upload provider profile photo:", error);
      photoStatus.textContent = error.message || "Your profile photo could not be uploaded.";
      toast(photoStatus.textContent, "error");
    } finally {
      input.value = "";
      button.disabled = false;
    }
  });

  async function loadProviderAvatar(forceRefresh = false) {
    const fallback = safeImageUrl(providerImageUrl(provider) || user.photoURL);
    const baseUrl = String(PAYMENT_API_BASE_URL || "").trim().replace(/\/+$/, "");
    if (!baseUrl) {
      renderAvatar(fallback);
      return;
    }
    const token = await user.getIdToken(forceRefresh);
    const response = await fetch(`${baseUrl}/api/provider/profile-image`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (response.status === 404) {
      renderAvatar(fallback);
      return;
    }
    if (!response.ok) {
      throw new Error(`Profile photo could not be loaded (${response.status}).`);
    }
    const nextUrl = URL.createObjectURL(await response.blob());
    const previousUrl = avatarObjectUrl;
    avatarObjectUrl = nextUrl;
    renderAvatar(nextUrl);
    if (previousUrl) URL.revokeObjectURL(previousUrl);
  }

  async function loadReviews() {
    try {
      const [byProviderId, byProviderUid] = await Promise.all([
        getDocs(query(collection(db, "reviews"), where("providerId", "==", user.uid))),
        getDocs(query(collection(db, "reviews"), where("providerUid", "==", user.uid)))
      ]);
      const uniqueReviews = new Map();
      for (const snapshot of [...byProviderId.docs, ...byProviderUid.docs]) {
        uniqueReviews.set(snapshot.id, { ...snapshot.data(), id: snapshot.id });
      }
      reviews = [...uniqueReviews.values()].sort((left, right) =>
        dateMillis(right.createdAt || right.reviewDate || right.reviewedAt || right.date)
        - dateMillis(left.createdAt || left.reviewDate || left.reviewedAt || left.date));
      renderReviews();
    } catch (error) {
      console.error("Could not load provider reviews:", error);
      document.getElementById("providerReviewsList").innerHTML =
        '<div class="profile-empty">Customer reviews could not be loaded.</div>';
      document.getElementById("providerAverageRating").textContent = "—";
    }
  }

  try {
    if (!auth || !db) throw new Error("Firebase is not initialized. Check your connection and try again.");
    await auth.authStateReady();
    user = auth.currentUser;
    if (!user || user.uid !== session.uid) {
      throw new Error("Your sign-in could not be verified. Please sign in again.");
    }
    const [providerData, userSnapshot, verificationData] = await Promise.all([
      getProvider(user.uid),
      getDoc(doc(db, "users", user.uid)),
      getVerificationRequest(user.uid)
    ]);
    if (!providerData) throw new Error("Your SkillConnect provider profile could not be found.");
    if (userSnapshot.exists() && userSnapshot.data().role !== "Service Provider") {
      throw new Error("This profile is not linked to a Service Provider account.");
    }
    provider = providerData;
    userProfile = userSnapshot.exists() ? userSnapshot.data() : {};
    verification = verificationData;
    renderProfile();

    loadProviderAvatar().catch(error => {
      console.error("Could not load provider profile photo:", error);
      photoStatus.textContent = "Profile photo could not be loaded.";
    });
    loadReviews();

    const stopWatchingBookings = watchProviderBookings(user.uid, rows => {
      bookings = rows;
      renderBookings();
    }, error => {
      console.error("Could not load provider profile bookings:", error);
      document.getElementById("providerRecentBookings").innerHTML =
        '<div class="profile-empty">Your bookings could not be loaded. Refresh the page to try again.</div>';
      for (const id of ["providerTotalBookings", "providerPendingBookings", "providerCompletedBookings"]) {
        document.getElementById(id).textContent = "—";
      }
    });
    if (typeof stopWatchingBookings === "function") unsubscribers.push(stopWatchingBookings);

    unsubscribers.push(onSnapshot(
      query(collection(db, "commissions"), where("providerId", "==", user.uid)),
      snapshot => {
        commissions = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        commissionsLoaded = true;
        renderEarnings();
      },
      error => {
        console.error("Could not load provider commission records:", error);
        commissionsError = true;
        commissionsLoaded = true;
        showPageError("Provider earnings could not be loaded. Please try again later.");
        renderEarnings();
      }
    ));
    unsubscribers.push(onSnapshot(
      query(collection(db, "payouts"), where("providerId", "==", user.uid)),
      snapshot => {
        payouts = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        payoutsLoaded = true;
        renderEarnings();
      },
      error => {
        console.error("Could not load provider payout records:", error);
        payoutsError = true;
        payoutsLoaded = true;
        showPageError("Provider payout records could not be loaded. Please try again later.");
        renderEarnings();
      }
    ));
    unsubscribers.push(onSnapshot(
      query(collection(db, "transactions"), where("providerId", "==", user.uid)),
      snapshot => {
        transactions = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        transactionsLoaded = true;
        renderEarnings();
      },
      error => {
        console.error("Could not load provider transaction records:", error);
        transactionsError = true;
        transactionsLoaded = true;
        showPageError("Provider transaction records could not be loaded. Payouts may still appear below.");
        renderEarnings();
      }
    ));

    window.addEventListener("pagehide", () => {
      unsubscribers.forEach(unsubscribe => unsubscribe());
      if (avatarObjectUrl) URL.revokeObjectURL(avatarObjectUrl);
    }, { once: true });
  } catch (error) {
    console.error("Could not load provider profile:", error);
    showPageError(error.message || "Your provider profile could not be loaded. Please refresh the page.");
    document.querySelector("[data-profile-name]").textContent = "Profile unavailable";
  }
}
