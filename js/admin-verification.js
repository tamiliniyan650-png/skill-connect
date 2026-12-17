import { initShell, refreshIcons, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { listVerificationRequests, reviewProviderApplication } from "./providers.js";

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  const container = document.getElementById("verificationTable");
  const search = document.getElementById("searchProvider");
  const categoryFilter = document.getElementById("categoryFilter");
  const statusFilter = document.getElementById("statusFilter");
  let applications = [];

  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const displayStatus = status => ({
    pending: "Pending",
    under_review: "Under review",
    verified: "Verified",
    approved: "Verified",
    rejected: "Rejected",
    resubmission_required: "Resubmission required"
  }[status] || "Pending");

  function dateText(value) {
    if (!value) return "—";
    const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
  }

  function renderUploadedFile(file, label) {
    const dataUrl = String(file?.dataUrl || "");
    const type = String(file?.contentType || "");
    const prefix = {
      "image/jpeg": "data:image/jpeg;base64,",
      "image/png": "data:image/png;base64,",
      "application/pdf": "data:application/pdf;base64,"
    }[type];
    if (!prefix || !dataUrl.startsWith(prefix)
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(dataUrl.slice(prefix.length))) {
      return `<p class="muted">${escapeHTML(label)} unavailable or invalid.</p>`;
    }
    if (type === "application/pdf") {
      return `<p><a href="${escapeHTML(dataUrl)}" target="_blank" rel="noopener noreferrer">Open ${escapeHTML(file.originalName || label)}</a></p>`;
    }
    return `<img class="admin-verification-image" src="${escapeHTML(dataUrl)}" alt="${escapeHTML(label)}">`;
  }

  function renderApplication(application) {
    const personal = application.personalDetails || {};
    const business = application.businessDetails || {};
    const identity = application.identityVerification || {};
    const skill = application.skillVerification || {};
    const attachments = application.attachments || {};
    const methods = (Array.isArray(skill.methods) ? skill.methods : []).map(method => ({
      certificate: "Certificate / licence",
      experience: "Practical experience",
      portfolio: "Portfolio"
    }[method] || method));
    const certificateFiles = Array.isArray(attachments.certificates) ? attachments.certificates : [];
    const certificates = (Array.isArray(skill.certificates) ? skill.certificates : []).filter(item =>
      item && typeof item === "object"
    ).map((item, index) => `
      <li><strong>${escapeHTML(item.title || "Certificate")}</strong> — ${escapeHTML(item.type || "Evidence")}${renderUploadedFile(certificateFiles[index], "Certificate file")}</li>
    `).join("");
    const portfolioFiles = Array.isArray(attachments.portfolio) ? attachments.portfolio : [];
    const portfolio = (Array.isArray(skill.portfolio) ? skill.portfolio : []).filter(item =>
      item && typeof item === "object"
    ).map(item => {
      const index = skill.portfolio.indexOf(item);
      const link = /^https?:\/\//i.test(String(item.link || "")) ? String(item.link) : "";
      return `<li><strong>${escapeHTML(item.title || "Project")}</strong> — ${escapeHTML(item.description || "")}${link ? ` · <a href="${escapeHTML(link)}" target="_blank" rel="noopener noreferrer">Work sample</a>` : ""}${renderUploadedFile(portfolioFiles[index], "Project photograph")}</li>`;
    }).join("");
    const workPhotos = Array.isArray(skill.experience?.workPhotos) ? skill.experience.workPhotos : [];
    const experiencePhotoFiles = Array.isArray(attachments.experiencePhotos) ? attachments.experiencePhotos : [];
    const refs = Array.isArray(skill.experience?.references)
      ? skill.experience.references.filter(item => typeof item === "string")
      : [];
    const status = application.verificationStatus || "pending";
    const statusClass = status === "verified" || status === "approved"
      ? "approved"
      : ["pending", "under_review", "rejected", "resubmission_required"].includes(status) ? status : "pending";
    const uid = application.providerUid || application.userId;
    return `
      <tr class="verification-application-row">
        <td><strong>${escapeHTML(personal.fullName || "Provider")}</strong><small>${escapeHTML(personal.email || "")}</small></td>
        <td>${escapeHTML(business.businessName || "Independent provider")}</td>
        <td>${escapeHTML(business.category || "—")}</td>
        <td>${Number(business.yearsExperience || 0)} yrs</td>
        <td><span class="status status-${statusClass}">${escapeHTML(displayStatus(status))}</span></td>
        <td><details class="verification-review-details"><summary>Review details and evidence</summary>
          <div class="verification-review-content">
            <section><h3>Personal details</h3><p>${escapeHTML(personal.fullName || "—")} · ${escapeHTML(personal.email || "—")} · ${escapeHTML(personal.mobile || "—")}</p></section>
            <section><h3>Business details</h3><p>${escapeHTML(business.businessName || "Independent provider")} · ${escapeHTML(business.category || "—")}</p><p>${escapeHTML(business.address || "—")}, ${escapeHTML(business.city || "—")}</p><p><strong>Skills:</strong> ${escapeHTML(business.skills || (business.services || []).join(", ") || "—")}</p><p><strong>Experience:</strong> ${Number(business.yearsExperience || 0)} years</p><p>${escapeHTML(business.description || "")}</p></section>
            <section><h3>Profile picture</h3>${attachments.profilePicture ? renderUploadedFile(attachments.profilePicture, "Profile picture") : `<p class="muted">No profile picture uploaded.</p>`}</section>
            <section><h3>Identity details</h3><p>${escapeHTML(identity.documentType || "—")}${identity.expiryDate ? ` · Expires ${escapeHTML(identity.expiryDate)}` : ""}</p><p>Document numbers are not collected.</p>${renderUploadedFile(attachments.identityDocument, "Identity document")}</section>
            <section><h3>Skill verification</h3><p><strong>Selected methods:</strong> ${escapeHTML(methods.join(", ") || "—")}</p>${certificates ? `<p>Certificates / licences</p><ul>${certificates}</ul>` : ""}${skill.experience?.previousWorkDescription ? `<p><strong>Practical experience (${Number(skill.experience.years || 0)} years):</strong> ${escapeHTML(skill.experience.previousWorkDescription)}</p>` : ""}${workPhotos.length ? `<p>Previous work photographs</p><ul>${workPhotos.map((item, index) => `<li>${escapeHTML(item?.title || "Previous work photograph")}${renderUploadedFile(experiencePhotoFiles[index], "Work photograph")}</li>`).join("")}</ul>` : ""}${refs.length ? `<p><strong>References${skill.experience?.referencesPublic === true ? " (approved for public profile)" : " (private; not published)"}:</strong> ${escapeHTML(refs.join(" · "))}</p>` : ""}${portfolio ? `<p>Portfolio projects</p><ul>${portfolio}</ul>` : ""}</section>
            <section><h3>Submission / review</h3><p>Submitted: ${escapeHTML(dateText(application.submittedAt))} · Last reviewed: ${escapeHTML(dateText(application.reviewedAt))}</p>${application.adminRemarks ? `<p><strong>Admin remarks:</strong> ${escapeHTML(application.adminRemarks)}</p>` : ""}</section>
            <div class="verification-review-actions">
              <button class="btn btn-secondary btn-sm" type="button" data-review="under_review" data-provider="${escapeHTML(uid)}">Mark under review</button>
              <button class="btn btn-primary btn-sm" type="button" data-review="approved" data-provider="${escapeHTML(uid)}">Approve verification</button>
              <button class="btn btn-outline btn-sm" type="button" data-review="resubmission_required" data-provider="${escapeHTML(uid)}">Request resubmission</button>
              <button class="btn btn-danger btn-sm" type="button" data-review="rejected" data-provider="${escapeHTML(uid)}">Reject</button>
            </div>
          </div>
        </details></td>
      </tr>
    `;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const category = categoryFilter.value;
    const status = statusFilter.value;
    const filtered = applications.filter(application => {
      const personal = application.personalDetails || {};
      const business = application.businessDetails || {};
      const currentStatus = application.verificationStatus || "pending";
      const searchMatch = [personal.fullName, personal.email, business.businessName, business.category]
        .some(value => String(value || "").toLowerCase().includes(query));
      return searchMatch
        && (!category || business.category === category)
        && (!status || currentStatus === status);
    });
    document.getElementById("totalApplications").textContent = applications.length;
    document.getElementById("pendingApplications").textContent = applications.filter(item => ["pending", "under_review"].includes(item.verificationStatus || "pending")).length;
    document.getElementById("approvedApplications").textContent = applications.filter(item => item.verificationStatus === "verified").length;
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><i data-lucide="file-search"></i><h3>No verification applications found</h3><p class="muted">Try another search or filter.</p></div>`;
      refreshIcons();
      return;
    }
    container.innerHTML = `
      <table class="verification-admin-table">
        <thead><tr><th>Provider</th><th>Business</th><th>Category</th><th>Experience</th><th>Status</th><th>Application</th></tr></thead>
        <tbody>${filtered.map(renderApplication).join("")}</tbody>
      </table>
    `;
    refreshIcons();
  }

  async function loadApplications() {
    container.innerHTML = `<div class="loading">Loading verification applications…</div>`;
    try {
      applications = await listVerificationRequests();
      const categories = [...new Set(applications.map(item => item.businessDetails?.category).filter(Boolean))].sort();
      categoryFilter.replaceChildren(new Option("All categories", ""));
      categories.forEach(category => categoryFilter.add(new Option(category, category)));
      render();
    } catch (error) {
      console.error("Could not load provider verification applications:", error);
      container.innerHTML = `<div class="error-message"><h3>Unable to load applications</h3><p>${escapeHTML(error.message)}</p><button class="btn btn-primary" id="retryBtn">Try again</button></div>`;
    }
  }

  container.addEventListener("click", async event => {
    const reviewButton = event.target.closest("[data-review]");
    if (!reviewButton) return;
    const status = reviewButton.dataset.review;
    const uid = reviewButton.dataset.provider;
    let remarks = "";
    if (["rejected", "resubmission_required"].includes(status)) {
      remarks = window.prompt(status === "rejected"
        ? "Explain why this application is being rejected:"
        : "Explain what the provider must update before resubmitting:") || "";
      if (remarks.trim().length < 5) {
        toast("Please provide an explanation of at least five characters.", "error");
        return;
      }
    } else if (!window.confirm(status === "approved" ? "Approve this provider verification?" : "Mark this application as under review?")) {
      return;
    }
    reviewButton.disabled = true;
    try {
      await reviewProviderApplication(uid, status, remarks);
      toast(`Verification ${displayStatus(status).toLowerCase()}.`, "success");
      await loadApplications();
    } catch (error) {
      console.error("Could not save provider verification review:", error);
      toast(error.message || "The review could not be saved.", "error");
      reviewButton.disabled = false;
    }
  });

  container.addEventListener("click", event => {
    if (event.target.closest("#retryBtn")) loadApplications();
  });
  search.addEventListener("input", render);
  categoryFilter.addEventListener("change", render);
  statusFilter.addEventListener("change", render);
  document.getElementById("refreshBtn").addEventListener("click", loadApplications);
  await loadApplications();
}
