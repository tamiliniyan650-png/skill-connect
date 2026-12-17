import { getSession, initShell, refreshIcons, setSession, toast } from "./app.js";
import { auth, db } from "./firebase-config.js";
import { requireAuth } from "./guards.js";
import { getProvider, getVerificationRequest, submitProviderApplication } from "./providers.js";
import { compressImageToJpeg } from "./image-utils.js";
import { watchCategories } from "./catalog.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const session = requireAuth(["Service Provider"]);
if (session) {
  initShell("Service Provider");

  const form = document.getElementById("verificationForm");
  const notice = document.getElementById("applicationNotice");
  const statusBadge = document.getElementById("verificationStatus");
  const suggestions = {
    electrician: "Describe relevant electrical training or licences, if applicable. These are suggestions, not universal requirements.",
    plumber: "Describe relevant plumbing training or completed work.",
    carpenter: "Describe previous projects and practical experience.",
    tutor: "Consider educational qualifications or a description of your teaching experience.",
    beautician: "Describe beauty training or experience.",
    "beauty professional": "Describe beauty training or experience.",
    photographer: "A photography portfolio is a useful way to show your work.",
    "home cleaning": "Consider previous work evidence or a description of your cleaning experience.",
    "cleaning service": "Consider previous work evidence or a description of your cleaning experience.",
    mechanic: "Describe technical training or practical experience."
  };
  const UPLOAD_LIMITS = Object.freeze({
    firestoreDocumentBytes: 1024 * 1024,
    serializedDocumentBytes: 850 * 1024,
    encodedFilesBytes: 650 * 1024,
    fileBytes: 450 * 1024,
    profileImageBytes: 160 * 1024,
    otherImageBytes: 180 * 1024,
    sourceImageBytes: 25 * 1024 * 1024,
    encodedFileBytes: 615000
  });
  const selectedFiles = new Map();
  const storedFiles = new Map();
  const preparedFiles = new Map();
  const preparationErrors = new Map();
  const preparationTasks = new Map();
  const previewUrls = new Map();
  const invalidFiles = new Set();
  let loadedVerification = null;
  let currentStep = 1;
  let certificateCounter = 0;
  let experiencePhotoCounter = 0;
  let portfolioCounter = 0;
  let isSubmitting = false;
  let categoryConfigs = [];

  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const getField = name => form.elements.namedItem(name);
  const today = new Date();
  getField("expiryDate").min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  function safeDataUrl(file) {
    const prefixes = {
      "image/jpeg": "data:image/jpeg;base64,",
      "image/png": "data:image/png;base64,",
      "application/pdf": "data:application/pdf;base64,"
    };
    const prefix = prefixes[file?.contentType];
    if (!prefix || typeof file.originalName !== "string"
      || file.originalName.length < 1 || file.originalName.length > 255
      || !Number.isInteger(file.size) || file.size < 1 || file.size > UPLOAD_LIMITS.fileBytes
      || typeof file.dataUrl !== "string" || !file.dataUrl.startsWith(prefix)) return "";
    const encoded = file.dataUrl.slice(prefix.length);
    return file.dataUrl.length <= UPLOAD_LIMITS.encodedFileBytes
      && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded) ? file.dataUrl : "";
  }

  function fileLabel(key) {
    return selectedFiles.get(key)?.name || storedFiles.get(key)?.originalName || "";
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  function encodedByteLength(dataUrl) {
    return new TextEncoder().encode(dataUrl).byteLength;
  }

  function hasFile(key) {
    return selectedFiles.has(key) || storedFiles.has(key);
  }

  function renderFilePreview(key, file, input, previewId) {
    const preview = document.getElementById(previewId);
    const oldUrl = previewUrls.get(key);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    previewUrls.delete(key);
    if (!file) {
      preview.innerHTML = "";
      return;
    }

    const prepared = preparedFiles.get(key);
    let url = prepared?.dataUrl || "";
    let contentType = prepared?.contentType || file.type || file.contentType;
    if (!url && file instanceof File) {
      url = URL.createObjectURL(file);
      previewUrls.set(key, url);
    } else if (!url) {
      url = safeDataUrl(file);
    }
    if (!url) {
      preview.innerHTML = `<span class="error-message">Saved file preview is unavailable. Select the file again.</span>`;
      return;
    }
    const media = contentType === "application/pdf"
      ? `<iframe class="verification-file-pdf" title="Selected PDF preview" src="${url}"></iframe>`
      : `<img class="verification-file-image" alt="Selected image preview" src="${url}">`;
    const name = file.name || file.originalName || "Selected file";
    const sizeDetails = prepared
      ? `${formatBytes(prepared.originalSize)} original · ${formatBytes(prepared.size)} saved · ${formatBytes(prepared.encodedBytes)} Base64`
      : `${formatBytes(file.size || 0)} selected`;
    const preparationError = preparationErrors.get(key);
    preview.innerHTML = `
      ${media}<div class="file-preview-controls"><span class="file-preview-name">${escapeHTML(name)} · ${escapeHTML(sizeDetails)}</span>
      <button class="btn btn-outline btn-sm" type="button" data-remove-file="${escapeHTML(key)}">Remove</button></div>
      ${preparationError ? `<span class="file-preparation-error">${escapeHTML(preparationError)}</span>` : ""}
    `;
    preview.dataset.fileInput = input?.id || "";
    updateUploadSizeSummary();
  }

  function configureFileInput(input, key, previewId, allowedPdf) {
    const validate = file => {
      const extension = file.name.split(".").pop().toLowerCase();
      const types = {
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        pdf: "application/pdf"
      };
      const allowedExtensions = allowedPdf ? ["jpg", "jpeg", "png", "pdf"] : ["jpg", "jpeg", "png"];
      if (!file.name || file.name.length > 255) {
        return "The selected filename must be between 1 and 255 characters.";
      }
      if (file.size < 1) {
        return "Empty files cannot be uploaded.";
      }
      if (file.size > UPLOAD_LIMITS.sourceImageBytes) {
        return `This source file is ${formatBytes(file.size)}; the browser preparation limit is ${formatBytes(UPLOAD_LIMITS.sourceImageBytes)}. It remains selected, but choose a smaller file to continue.`;
      }
      if (!allowedExtensions.includes(extension) || types[extension] !== file.type) {
        return "Choose a supported file whose extension and file type match.";
      }
      return "";
    };
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) {
        return;
      }
      selectedFiles.set(key, file);
      storedFiles.delete(key);
      preparedFiles.delete(key);
      preparationErrors.delete(key);
      invalidFiles.delete(key);
      const error = validate(file);
      if (error) {
        invalidFiles.add(key);
        preparationErrors.set(key, error);
        renderFilePreview(key, file, input, previewId);
        toast(error, "error");
        return;
      }
      renderFilePreview(key, file, input, previewId);
      const task = prepareSelectedFile(file, key);
      preparationTasks.set(key, task);
      try {
        const prepared = await task;
        if (selectedFiles.get(key) !== file) return;
        preparedFiles.set(key, prepared);
        preparationErrors.delete(key);
        renderFilePreview(key, file, input, previewId);
      } catch (preparationError) {
        if (selectedFiles.get(key) !== file) return;
        const message = preparationError.message || `Could not prepare ${file.name} for Firestore.`;
        preparationErrors.set(key, message);
        renderFilePreview(key, file, input, previewId);
        toast(message, "error");
      } finally {
        if (preparationTasks.get(key) === task) preparationTasks.delete(key);
        updateUploadSizeSummary();
      }
    });

    const preview = document.getElementById(previewId);
    preview.dataset.fileInput = input.id;
    preview.addEventListener("dragover", event => {
      event.preventDefault();
      preview.classList.add("drag-over");
    });
    preview.addEventListener("dragleave", () => preview.classList.remove("drag-over"));
    preview.addEventListener("drop", event => {
      event.preventDefault();
      preview.classList.remove("drag-over");
      const file = event.dataTransfer.files?.[0];
      if (!file) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function restoreFile(key, file, input, previewId) {
    if (!file || !safeDataUrl(file)) return;
    storedFiles.set(key, file);
    renderFilePreview(key, file, input, previewId);
  }

  function updateUploadSizeSummary() {
    const summary = document.getElementById("uploadSizeSummary");
    if (!summary) return;
    const keys = [...new Set([...selectedFiles.keys(), ...storedFiles.keys()])];
    if (!keys.length) {
      summary.textContent = "No files selected.";
      summary.classList.remove("has-error");
      return;
    }

    let encodedTotal = 0;
    const items = keys.map(key => {
      const name = fileLabel(key) || key;
      const error = preparationErrors.get(key);
      const prepared = preparedFiles.get(key);
      const stored = storedFiles.get(key);
      if (error) {
        return `<li><strong>${escapeHTML(name)}:</strong> ${escapeHTML(error)}</li>`;
      }
      if (prepared) {
        encodedTotal += prepared.encodedBytes;
        return `<li><strong>${escapeHTML(name)}:</strong> ${formatBytes(prepared.originalSize)} original → ${formatBytes(prepared.size)} saved, ${formatBytes(prepared.encodedBytes)} Base64</li>`;
      }
      if (stored) {
        const encodedBytes = encodedByteLength(stored.dataUrl);
        encodedTotal += encodedBytes;
        return `<li><strong>${escapeHTML(name)}:</strong> ${formatBytes(stored.size)} saved, ${formatBytes(encodedBytes)} Base64</li>`;
      }
      if (selectedFiles.has(key)) {
        return `<li><strong>${escapeHTML(name)}:</strong> preparing ${formatBytes(selectedFiles.get(key).size)} file…</li>`;
      }
      return "";
    }).filter(Boolean);
    const overLimit = encodedTotal > UPLOAD_LIMITS.encodedFilesBytes;
    summary.classList.toggle("has-error", overLimit || keys.some(key => preparationErrors.has(key)));
    summary.innerHTML = `<ul>${items.join("")}</ul><p>Combined Base64 data: ${formatBytes(encodedTotal)} / ${formatBytes(UPLOAD_LIMITS.encodedFilesBytes)} safe limit.</p>${overLimit ? `<p class="file-preparation-error">The selected files exceed the combined encoded-data limit. The largest files are listed above; reduce their sizes or remove a file before submitting.</p>` : ""}`;
  }

  async function compressImage(file, key) {
    const isProfile = key === "profilePicture";
    return compressImageToJpeg(file, {
      maxDimension: isProfile ? 1280 : 1600,
      initialQuality: isProfile ? 0.84 : 0.88,
      targetBytes: isProfile
        ? UPLOAD_LIMITS.profileImageBytes
        : UPLOAD_LIMITS.otherImageBytes,
      maxBytes: UPLOAD_LIMITS.fileBytes
    });
  }

  async function prepareSelectedFile(file, key) {
    if (file.size > UPLOAD_LIMITS.sourceImageBytes) {
      throw new Error(`${file.name} is ${formatBytes(file.size)}, above the ${formatBytes(UPLOAD_LIMITS.sourceImageBytes)} browser preparation limit. It remains selected; choose a smaller file or use a secure file service instead of Firestore.`);
    }

    let blob = file;
    let contentType = file.type;
    if (key !== "identityDocument" && file.type.startsWith("image/")) {
      blob = await compressImage(file, key);
      contentType = blob.type;
    } else if (file.size > UPLOAD_LIMITS.fileBytes) {
      throw new Error(`${file.name} is ${formatBytes(file.size)}. Identity documents and PDFs are preserved unchanged and must be ${formatBytes(UPLOAD_LIMITS.fileBytes)} or smaller for safe Firestore storage. Compress or rescan it locally; if the original cannot be reduced, use a privacy-approved secure document service or administrator-managed intake. The file remains selected and was not discarded.`);
    }

    if (blob.size > UPLOAD_LIMITS.fileBytes) {
      throw new Error(`${file.name} is ${formatBytes(blob.size)} after preparation; the per-file Firestore limit is ${formatBytes(UPLOAD_LIMITS.fileBytes)}. Choose a smaller image or use privacy-approved secure document storage for the original. The selected file remains available.`);
    }

    const dataUrl = await readFileAsDataUrl(blob, file.name);
    const encodedBytes = encodedByteLength(dataUrl);
    if (encodedBytes > UPLOAD_LIMITS.encodedFileBytes) {
      throw new Error(`${file.name} requires ${formatBytes(encodedBytes)} of Base64 data; the per-file encoded limit is ${formatBytes(UPLOAD_LIMITS.encodedFileBytes)}. Choose a smaller file; the selected contents were not discarded.`);
    }
    return {
      contentType,
      size: blob.size,
      originalSize: file.size,
      encodedBytes,
      dataUrl
    };
  }
  function getAuthenticatedUser() {
    if (auth.currentUser) return Promise.resolve(auth.currentUser);
    return new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      unsubscribe = onAuthStateChanged(auth, user => {
        unsubscribe();
        if (user) resolve(user);
        else reject(new Error("Please sign in again to continue verification."));
      }, error => {
        unsubscribe();
        reject(error);
      });
    });
  }

  function setStatus(status) {
    const labels = {
      not_submitted: "NOT SUBMITTED",
      pending: "PENDING REVIEW",
      under_review: "UNDER REVIEW",
      verified: "VERIFIED",
      rejected: "REJECTED",
      resubmission_required: "RESUBMISSION REQUIRED"
    };
    const classes = {
      pending: "badge-warning",
      under_review: "badge-warning",
      verified: "badge-success",
      rejected: "badge-danger",
      resubmission_required: "badge-danger",
      not_submitted: "badge-warning"
    };
    statusBadge.textContent = labels[status] || labels.not_submitted;
    statusBadge.className = `badge ${classes[status] || classes.not_submitted}`;
  }

  function renderCategories(selectedCategory = "") {
    const categorySelect = getField("category");
    const categories = categoryConfigs.filter(item => item.active === true || item.name === selectedCategory);
    categorySelect.replaceChildren(new Option("Select a category", ""));
    categories.forEach(item => categorySelect.add(new Option(item.name, item.name)));
    if (selectedCategory && !categories.some(item => item.name === selectedCategory)) {
      categorySelect.add(new Option(selectedCategory, selectedCategory));
    }
    categorySelect.value = selectedCategory;
  }

  function categorySuggestion(category) {
    const categoryName = String(category || "");
    const categoryConfig = categoryConfigs.find(item =>
      String(item.name || "").toLowerCase() === categoryName.toLowerCase()
    );
    const configured = categoryConfig?.verificationSuggestions;
    const detail = Array.isArray(configured) ? configured.join(", ") : configured || suggestions[categoryName.toLowerCase()];
    document.getElementById("categorySuggestions").innerHTML = detail
      ? `<strong>Suggestions for ${escapeHTML(category)}:</strong> ${escapeHTML(detail)}`
      : "Choose the evidence that best represents your work. Category suggestions are guidance only; no specific certificate is universally required.";
  }

  function showStep(step) {
    currentStep = step;
    document.querySelectorAll("[data-step]").forEach(panel => {
      panel.hidden = Number(panel.dataset.step) !== step;
    });
    document.querySelectorAll("[data-step-label]").forEach(label => {
      const number = Number(label.dataset.stepLabel);
      label.classList.toggle("active", number === step);
      label.classList.toggle("complete", number < step);
    });
    if (step === 4) renderSummary();
    window.scrollTo({ top: 0, behavior: "smooth" });
    refreshIcons();
  }

  function addCertificate(data = {}, file = null) {
    const id = `certificate_${certificateCounter++}`;
    const key = `certificate_${id}`;
    const element = document.createElement("article");
    element.className = "evidence-card";
    element.dataset.fileKey = key;
    element.innerHTML = `
      <div class="form-grid">
        <div class="field"><label for="${id}_title">Certificate / licence title</label><input id="${id}_title" data-title maxlength="120" value="${escapeHTML(data.title || "")}"></div>
        <div class="field"><label for="${id}_type">Evidence type</label><select id="${id}_type" data-type><option>Professional certificate</option><option>Educational certificate</option><option>Training certificate</option><option>Professional licence</option></select></div>
        <div class="field full"><label for="${id}_file">Certificate file <span class="required-label">Required when selected</span></label><input id="${id}_file" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"><div class="file-preview" id="${id}_preview"></div></div>
      </div>
      <button class="text-button" type="button" data-remove-entry>Remove certificate</button>
    `;
    document.getElementById("certificateList").append(element);
    const type = element.querySelector("[data-type]");
    if (data.type) type.value = data.type;
    const input = element.querySelector('input[type="file"]');
    configureFileInput(input, key, `${id}_preview`, true);
    restoreFile(key, file, input, `${id}_preview`);
  }

  function addExperiencePhoto(data = {}, file = null) {
    const id = `experience_photo_${experiencePhotoCounter++}`;
    const key = `experience_${id}`;
    const element = document.createElement("article");
    element.className = "evidence-card";
    element.dataset.fileKey = key;
    element.innerHTML = `
      <div class="field"><label for="${id}_title">Photo description <span class="optional-label">Optional</span></label><input id="${id}_title" data-title maxlength="120" value="${escapeHTML(data.title || "")}"></div>
      <div class="field" style="margin-top:12px"><label for="${id}_file">Work photograph (JPG or PNG)</label><input id="${id}_file" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png"><div class="file-preview" id="${id}_preview"></div></div>
      <button class="text-button" type="button" data-remove-entry>Remove photograph</button>
    `;
    document.getElementById("experiencePhotoList").append(element);
    const input = element.querySelector('input[type="file"]');
    configureFileInput(input, key, `${id}_preview`, false);
    restoreFile(key, file, input, `${id}_preview`);
  }

  function addPortfolio(data = {}, file = null) {
    const id = `portfolio_${portfolioCounter++}`;
    const key = `portfolio_${id}`;
    const element = document.createElement("article");
    element.className = "evidence-card";
    element.dataset.fileKey = key;
    element.innerHTML = `
      <div class="form-grid">
        <div class="field"><label for="${id}_title">Project title</label><input id="${id}_title" data-title maxlength="120" value="${escapeHTML(data.title || "")}"></div>
        <div class="field"><label for="${id}_link">Work sample link <span class="optional-label">Optional</span></label><input id="${id}_link" data-link type="url" maxlength="500" value="${escapeHTML(data.link || "")}" placeholder="https://"></div>
        <div class="field full"><label for="${id}_description">Project description</label><textarea id="${id}_description" data-description maxlength="800">${escapeHTML(data.description || "")}</textarea></div>
        <div class="field full"><label for="${id}_file">Project photograph (JPG or PNG)</label><input id="${id}_file" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png"><div class="file-preview" id="${id}_preview"></div></div>
      </div>
      <button class="text-button" type="button" data-remove-entry>Remove project</button>
    `;
    document.getElementById("portfolioList").append(element);
    const input = element.querySelector('input[type="file"]');
    configureFileInput(input, key, `${id}_preview`, false);
    restoreFile(key, file, input, `${id}_preview`);
  }

  function updateEvidenceSections() {
    const selected = [...form.querySelectorAll('input[name="method"]:checked')].map(input => input.value);
    document.getElementById("certificateSection").hidden = !selected.includes("certificate");
    document.getElementById("experienceSection").hidden = !selected.includes("experience");
    document.getElementById("portfolioSection").hidden = !selected.includes("portfolio");
  }

  function selectedCertificateEntries() {
    return [...document.querySelectorAll("#certificateList .evidence-card")].map(card => ({
      title: card.querySelector("[data-title]").value.trim(),
      type: card.querySelector("[data-type]").value
    }));
  }

  function selectedPortfolioEntries() {
    return [...document.querySelectorAll("#portfolioList .evidence-card")].map(card => ({
      title: card.querySelector("[data-title]").value.trim(),
      description: card.querySelector("[data-description]").value.trim(),
      link: card.querySelector("[data-link]").value.trim()
    }));
  }

  function selectedExperiencePhotos() {
    return [...document.querySelectorAll("#experiencePhotoList .evidence-card")].map(card => ({
      title: card.querySelector("[data-title]").value.trim()
    }));
  }

  function getApplication() {
    const methods = [...form.querySelectorAll('input[name="method"]:checked')].map(input => input.value);
    return {
      personalDetails: {
        fullName: getField("fullName").value.trim(),
        email: getField("email").value.trim(),
        mobile: getField("mobile").value.trim()
      },
      businessDetails: {
        businessName: getField("businessName").value.trim(),
        address: getField("address").value.trim(),
        city: getField("city").value.trim(),
        category: getField("category").value,
        skills: getField("professionalSkills").value.trim(),
        yearsExperience: Number(getField("yearsExperience").value),
        description: getField("businessDescription").value.trim()
      },
      identityVerification: {
        documentType: getField("documentType").value,
        expiryDate: getField("expiryDate").value
      },
      skillVerification: {
        methods,
        certificates: methods.includes("certificate") ? selectedCertificateEntries() : [],
        experience: methods.includes("experience") ? {
          years: Number(document.getElementById("skillExperienceYears").value),
          previousWorkDescription: document.getElementById("previousWork").value.trim(),
          references: document.getElementById("references").value.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
          referencesPublic: document.getElementById("referencesPublic").checked,
          workPhotos: selectedExperiencePhotos()
        } : {},
        portfolio: methods.includes("portfolio") ? selectedPortfolioEntries() : []
      }
    };
  }

  function readFileAsDataUrl(file, name = file.name || "selected file") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => {
        if (typeof reader.result !== "string") {
          reject(new Error(`Could not read ${name}. Select the file again.`));
          return;
        }
        resolve(reader.result);
      }, { once: true });
      reader.addEventListener("error", () => {
        reject(new Error(`Could not read ${name}. Select the file again.`));
      }, { once: true });
      reader.readAsDataURL(file);
    });
  }

  async function fileRecordFor(key) {
    const file = selectedFiles.get(key);
    if (file) {
      if (invalidFiles.has(key)) {
        throw new Error(`${file.name}: choose a supported JPG, PNG, or PDF file before submitting.`);
      }
      const preparationError = preparationErrors.get(key);
      if (preparationError) throw new Error(preparationError);
      const prepared = preparedFiles.get(key);
      if (!prepared) {
        throw new Error(`${file.name} is still being prepared. Wait for its size and preview to finish before submitting.`);
      }
      return {
        originalName: file.name,
        contentType: prepared.contentType,
        size: prepared.size,
        dataUrl: prepared.dataUrl
      };
    }
    const stored = storedFiles.get(key);
    if (stored && safeDataUrl(stored)) return stored;
    throw new Error(`The selected upload "${fileLabel(key) || key}" is unavailable. Select it again.`);
  }

  async function collectAttachments(application) {
    const methods = application.skillVerification.methods;
    const certificateCards = methods.includes("certificate")
      ? [...document.querySelectorAll("#certificateList .evidence-card")]
      : [];
    const experiencePhotoCards = methods.includes("experience")
      ? [...document.querySelectorAll("#experiencePhotoList .evidence-card")]
      : [];
    const portfolioCards = methods.includes("portfolio")
      ? [...document.querySelectorAll("#portfolioList .evidence-card")]
      : [];
    const fileKeys = [
      ...(hasFile("profilePicture") ? ["profilePicture"] : []),
      "identityDocument",
      ...certificateCards.map(card => card.dataset.fileKey),
      ...experiencePhotoCards.map(card => card.dataset.fileKey),
      ...portfolioCards.map(card => card.dataset.fileKey)
    ];
    await Promise.all([...preparationTasks.values()]);
    const includedKeys = new Set(fileKeys);
    const selectedKeys = [...new Set([...selectedFiles.keys(), ...storedFiles.keys()])];
    const unusedKeys = selectedKeys.filter(key => !includedKeys.has(key));
    if (unusedKeys.length) {
      const names = unusedKeys.map(key => fileLabel(key) || key).join(", ");
      throw new Error(`These selected files are not part of the chosen verification methods: ${names}. Re-enable the matching method or remove those files before submitting. No selected file was discarded.`);
    }

    const attachments = {
      identityDocument: await fileRecordFor("identityDocument"),
      certificates: await Promise.all(certificateCards.map(card => fileRecordFor(card.dataset.fileKey))),
      experiencePhotos: await Promise.all(experiencePhotoCards.map(card => fileRecordFor(card.dataset.fileKey))),
      portfolio: await Promise.all(portfolioCards.map(card => fileRecordFor(card.dataset.fileKey)))
    };
    if (hasFile("profilePicture")) {
      attachments.profilePicture = await fileRecordFor("profilePicture");
    }

    const files = Object.entries(attachments)
      .flatMap(([field, value]) => Array.isArray(value)
        ? value.map(file => ({ field, file }))
        : value ? [{ field, file: value }] : []);
    const encodedTotal = files.reduce((total, item) => total + encodedByteLength(item.file.dataUrl), 0);
    updateUploadSizeSummary();
    if (encodedTotal > UPLOAD_LIMITS.encodedFilesBytes) {
      const largest = files
        .map(({ file }) => ({
          name: file.originalName,
          bytes: encodedByteLength(file.dataUrl)
        }))
        .sort((left, right) => right.bytes - left.bytes)
        .map(({ name, bytes }) => `${name}: ${formatBytes(bytes)} Base64`)
        .join("; ");
      throw new Error(`Combined Base64 file data is ${formatBytes(encodedTotal)}; the safe limit is ${formatBytes(UPLOAD_LIMITS.encodedFilesBytes)}. Selected files: ${largest}. Reduce the largest images or remove a file. If an identity original must be retained, use a privacy-approved secure document service or administrator-managed intake; none is configured here. Nothing has been uploaded or discarded.`);
    }

    const reviewFields = loadedVerification ? {
      ...(loadedVerification.adminRemarks !== undefined ? { adminRemarks: loadedVerification.adminRemarks } : {}),
      ...(loadedVerification.reviewedAt !== undefined ? { reviewedAt: loadedVerification.reviewedAt } : {}),
      ...(loadedVerification.reviewedBy !== undefined ? { reviewedBy: loadedVerification.reviewedBy } : {})
    } : {};
    const estimatedDocument = {
      ...application,
      ...reviewFields,
      userId: session.uid,
      verificationType: "provider",
      verificationStatus: loadedVerification?.verificationStatus || "pending",
      submittedAt: "serverTimestamp",
      attachments
    };
    const serializedDocumentBytes = new TextEncoder().encode(JSON.stringify(estimatedDocument)).byteLength + 32;
    if (serializedDocumentBytes > UPLOAD_LIMITS.serializedDocumentBytes) {
      const largest = files.map(({ file }) => ({
        name: file.originalName,
        bytes: encodedByteLength(file.dataUrl)
      })).sort((left, right) => right.bytes - left.bytes)
        .map(({ name, bytes }) => `${name} (${formatBytes(bytes)} Base64)`).join(", ");
      throw new Error(`The complete verification document is estimated at ${formatBytes(serializedDocumentBytes)}; the safe JSON limit is ${formatBytes(UPLOAD_LIMITS.serializedDocumentBytes)} and Firestore's hard limit is ${formatBytes(UPLOAD_LIMITS.firestoreDocumentBytes)}. Largest files: ${largest}. Reduce/compress images or remove a file. If an identity original must be retained, use a privacy-approved secure document service or administrator-managed intake; none is configured here. No contents were uploaded or discarded.`);
    }
    return attachments;
  }

  function validateStep(step) {
    const panel = document.querySelector(`[data-step="${step}"]`);
    const fields = [...panel.querySelectorAll("input,select,textarea")].filter(field => {
      if (field.closest("[hidden]")) return false;
      return field.required;
    });
    for (const field of fields) {
      if (!field.checkValidity()) {
        showStep(step);
        field.reportValidity();
        console.warn("Provider verification form validation failed.", {
          step,
          field: field.id || field.name || "unnamed"
        });
        toast(field.validationMessage || "Complete the required field before continuing.", "error");
        return false;
      }
    }
    if (step === 1 && invalidFiles.has("profilePicture")) {
      toast("Choose a valid profile picture or remove the invalid selection.", "error");
      return false;
    }
    if (step === 2) {
      if (!getField("documentType").value) {
        console.warn("Provider verification form validation failed.", { step, field: "documentType" });
        toast("Choose an identity document type.", "error");
        return false;
      }
      if (!hasFile("identityDocument") || invalidFiles.has("identityDocument")) {
        console.warn("Provider verification form validation failed.", { step, field: "identityDocument" });
        toast("Select a valid JPG, PNG, or PDF identity document. Its exact Firestore size will be checked before saving.", "error");
        return false;
      }
      if (getField("expiryDate").value && !getField("expiryDate").checkValidity()) {
        getField("expiryDate").reportValidity();
        console.warn("Provider verification form validation failed.", { step, field: "expiryDate" });
        return false;
      }
    }
    if (step === 3) {
      const application = getApplication().skillVerification;
      if (!application.methods.length) {
        console.warn("Provider verification form validation failed.", { step, field: "methods" });
        toast("Choose at least one skill verification method.", "error");
        return false;
      }
      if (application.methods.includes("certificate")
        && (!application.certificates.length || [...document.querySelectorAll("#certificateList .evidence-card")]
          .some(card => !card.querySelector("[data-title]").value.trim()
            || !hasFile(card.dataset.fileKey) || invalidFiles.has(card.dataset.fileKey)))) {
        console.warn("Provider verification form validation failed.", { step, field: "certificates" });
        toast("Add a certificate title and a valid certificate file for each entry.", "error");
        return false;
      }
      if (application.methods.includes("experience")
        && (!application.experience.previousWorkDescription
          || !document.getElementById("skillExperienceYears").value
          || !document.getElementById("skillExperienceYears").checkValidity())) {
        console.warn("Provider verification form validation failed.", { step, field: "experience" });
        toast("Add your years of experience and previous work description.", "error");
        return false;
      }
      if (application.methods.includes("experience")
        && [...document.querySelectorAll("#experiencePhotoList .evidence-card")]
          .some(card => !hasFile(card.dataset.fileKey) || invalidFiles.has(card.dataset.fileKey))) {
        console.warn("Provider verification form validation failed.", { step, field: "workPhotos" });
        toast("Select a valid JPG or PNG file for each previous work photograph.", "error");
        return false;
      }
      if (application.methods.includes("portfolio")
        && (!application.portfolio.length
          || application.portfolio.some((item, index) => !item.title || !item.description
            || !hasFile(document.querySelectorAll("#portfolioList .evidence-card")[index]?.dataset.fileKey)
            || invalidFiles.has(document.querySelectorAll("#portfolioList .evidence-card")[index]?.dataset.fileKey)))) {
        console.warn("Provider verification form validation failed.", { step, field: "portfolio" });
        toast("Each portfolio project needs a title, description and valid JPG or PNG file.", "error");
        return false;
      }
      for (const item of application.portfolio) {
        if (item.link && !/^https?:\/\//i.test(item.link)) {
          console.warn("Provider verification form validation failed.", { step, field: "portfolioLink" });
          toast("Work sample links must begin with https:// or http://.", "error");
          return false;
        }
      }
    }
    return true;
  }

  function renderSummary() {
    const application = getApplication();
    const certificateCards = [...document.querySelectorAll("#certificateList .evidence-card")];
    const experiencePhotoCards = [...document.querySelectorAll("#experiencePhotoList .evidence-card")];
    const portfolioCards = [...document.querySelectorAll("#portfolioList .evidence-card")];
    const methods = application.skillVerification.methods.map(value => ({
      certificate: "Certificates and licences",
      experience: "Practical experience",
      portfolio: "Project portfolio"
    }[value]));
    const portfolio = application.skillVerification.portfolio.map((item, index) => `<li><strong>${escapeHTML(item.title)}</strong> — ${escapeHTML(item.description)}${item.link ? ` · <a href="${escapeHTML(item.link)}" target="_blank" rel="noopener noreferrer">Work sample</a>` : ""} · ${escapeHTML(fileLabel(portfolioCards[index]?.dataset.fileKey) || "No file selected")}</li>`).join("");
    const certificates = application.skillVerification.certificates.map((item, index) => `<li>${escapeHTML(item.title)} (${escapeHTML(item.type)}) · ${escapeHTML(fileLabel(certificateCards[index]?.dataset.fileKey) || "No file selected")}</li>`).join("");
    const workPhotos = experiencePhotoCards.map(card => `<li>${escapeHTML(card.querySelector("[data-title]").value.trim() || "Previous work photograph")} · ${escapeHTML(fileLabel(card.dataset.fileKey) || "No file selected")}</li>`).join("");
    const references = (application.skillVerification.experience.references || []).map(value => escapeHTML(value)).join(" · ");
    const section = (title, step, content) => `
      <article class="summary-section"><div class="summary-section-heading"><h3>${title}</h3><button class="text-button" type="button" data-edit-step="${step}">Edit</button></div>${content}</article>
    `;
    document.getElementById("applicationSummary").innerHTML = [
      section("Personal and business", 1, `<p><strong>${escapeHTML(application.personalDetails.fullName)}</strong> · ${escapeHTML(application.personalDetails.email)} · ${escapeHTML(application.personalDetails.mobile)}</p><p>${escapeHTML(application.businessDetails.businessName || "Independent provider")} · ${escapeHTML(application.businessDetails.category)} · ${escapeHTML(application.businessDetails.city)}</p><p>${escapeHTML(application.businessDetails.address)}</p><p>${escapeHTML(application.businessDetails.skills || "No additional skills listed.")}</p><p>${application.businessDetails.yearsExperience} years experience</p><p>${escapeHTML(application.businessDetails.description)}</p>`),
      section("Identity verification", 2, `<p>${escapeHTML(application.identityVerification.documentType)}${application.identityVerification.expiryDate ? ` · Expires ${escapeHTML(application.identityVerification.expiryDate)}` : ""}</p><p>Identity document: ${escapeHTML(fileLabel("identityDocument") || "No file selected")}</p>${hasFile("profilePicture") ? `<p>Profile picture: ${escapeHTML(fileLabel("profilePicture"))}</p>` : ""}<p>Small files are stored as Base64 data in Firestore.</p>`),
      section("Skill verification", 3, `<p><strong>Selected methods:</strong> ${escapeHTML(methods.join(", "))}</p>${certificates ? `<p>Certificates</p><ul>${certificates}</ul>` : ""}${application.skillVerification.methods.includes("experience") ? `<p>${escapeHTML(application.skillVerification.experience.years)} years · ${escapeHTML(application.skillVerification.experience.previousWorkDescription)}</p>${references ? `<p><strong>Customer references:</strong> ${references}</p>` : ""}${workPhotos ? `<p>Previous work photographs</p><ul>${workPhotos}</ul>` : ""}` : ""}${portfolio ? `<p>Portfolio</p><ul>${portfolio}</ul>` : ""}`)
    ].join("");
  }

  document.getElementById("category").addEventListener("change", () => {
    categorySuggestion(getField("category").value);
  });
  renderCategories();
  categorySuggestion("");
  try {
    watchCategories(categories => {
      categoryConfigs = categories;
      const selectedCategory = getField("category").value;
      renderCategories(selectedCategory);
      categorySuggestion(selectedCategory);
    }, error => {
      console.error("Could not load verification categories:", error);
      notice.textContent = "Professional categories could not be loaded. Please try again later.";
    });
  } catch (error) {
    console.error("Could not subscribe to verification categories:", error);
    notice.textContent = "Professional categories could not be loaded. Please try again later.";
  }
  form.querySelectorAll('input[name="method"]').forEach(input => input.addEventListener("change", updateEvidenceSections));
  form.querySelectorAll("[data-next]").forEach(button => button.addEventListener("click", () => {
    if (validateStep(currentStep)) showStep(currentStep + 1);
  }));
  form.querySelectorAll("[data-back]").forEach(button => button.addEventListener("click", () => showStep(currentStep - 1)));
  const declaration = document.getElementById("declaration");
  const submitButton = document.getElementById("submitVerification");
  declaration.addEventListener("change", () => {
    submitButton.disabled = isSubmitting || !declaration.checked;
  });
  document.getElementById("addCertificate").addEventListener("click", () => addCertificate());
  document.getElementById("addExperiencePhoto").addEventListener("click", () => addExperiencePhoto());
  document.getElementById("addPortfolio").addEventListener("click", () => addPortfolio());
  configureFileInput(document.getElementById("profileFile"), "profilePicture", "profilePreview", false);
  configureFileInput(document.getElementById("identityFile"), "identityDocument", "identityPreview", true);
  form.addEventListener("click", event => {
    const removeFileButton = event.target.closest("[data-remove-file]");
    if (removeFileButton) {
      const key = removeFileButton.dataset.removeFile;
      const preview = removeFileButton.closest(".file-preview");
      const input = document.getElementById(preview.dataset.fileInput);
      const oldUrl = previewUrls.get(key);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      previewUrls.delete(key);
      selectedFiles.delete(key);
      storedFiles.delete(key);
      preparedFiles.delete(key);
      preparationErrors.delete(key);
      preparationTasks.delete(key);
      invalidFiles.delete(key);
      if (input) input.value = "";
      renderFilePreview(key, null, input, preview.id);
      return;
    }
    const removeEntry = event.target.closest("[data-remove-entry]");
    if (removeEntry) {
      const card = removeEntry.closest(".evidence-card");
      const key = card.dataset.fileKey;
      const oldUrl = previewUrls.get(key);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      previewUrls.delete(key);
      selectedFiles.delete(key);
      storedFiles.delete(key);
      preparedFiles.delete(key);
      preparationErrors.delete(key);
      preparationTasks.delete(key);
      invalidFiles.delete(key);
      card.remove();
      updateUploadSizeSummary();
      return;
    }
    const edit = event.target.closest("[data-edit-step]");
    if (edit) showStep(Number(edit.dataset.editStep));
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (isSubmitting) return;
    for (let step = 1; step <= 3; step += 1) {
      if (!validateStep(step)) {
        showStep(step);
        return;
      }
    }
    if (!document.getElementById("declaration").checked) {
      toast("Confirm the verification declaration before submitting.", "error");
      return;
    }
    const payload = getApplication();
    const button = submitButton;
    const progress = document.getElementById("submissionProgress");
    isSubmitting = true;
    button.disabled = true;
    progress.hidden = false;
    form.setAttribute("aria-busy", "true");
    try {
      payload.attachments = await collectAttachments(payload);
      const savedStatus = await submitProviderApplication(session.uid, payload);
      if (savedStatus === "pending") setSession({ ...getSession(), approvalStatus: "pending" });
      setStatus(savedStatus);
      notice.textContent = savedStatus === "pending"
        ? "Your verification application was submitted successfully and is pending review."
        : "Your updated verification details and files were saved. Your application status remains unchanged until an administrator reviews it.";
      form.hidden = true;
      console.info("Provider verification application submitted successfully.");
      toast("Verification application submitted.", "success");
    } catch (error) {
      console.error("Could not submit provider verification:", error);
      notice.textContent = error.message || "Your application could not be submitted. Please try again.";
      toast(notice.textContent, "error");
    } finally {
      isSubmitting = false;
      button.disabled = !declaration.checked;
      progress.hidden = true;
      form.removeAttribute("aria-busy");
    }
  });

  async function loadApplication() {
    const user = await getAuthenticatedUser();
    if (user.uid !== session.uid) throw new Error("The signed-in account does not match this provider profile.");
    const [provider, verification, userSnapshot] = await Promise.all([
      getProvider(session.uid),
      getVerificationRequest(session.uid),
      getDoc(doc(db, "users", session.uid))
    ]);
    if (!provider) throw new Error("Provider registration is missing. Please contact support.");
    loadedVerification = verification;
    if (!verification) {
      setStatus("not_submitted");
      const user = userSnapshot.exists() ? userSnapshot.data() : {};
      getField("fullName").value = user.name || provider.name || session.name || "";
      getField("email").value = user.email || provider.email || session.email || auth.currentUser?.email || "";
      getField("mobile").value = user.phone || provider.phone || auth.currentUser?.phoneNumber || "";
      getField("businessName").value = provider.business || "";
      getField("yearsExperience").value = provider.experience ?? "";
      getField("businessDescription").value = provider.description || "";
      getField("professionalSkills").value = provider.skills || "";
      getField("city").value = provider.city || "";
      getField("address").value = provider.address || "";
      renderCategories(provider.category || provider.service || "");
      categorySuggestion(getField("category").value);
      return;
    }

    const status = verification.verificationStatus || "pending";
    setStatus(status);
    if (!["rejected", "resubmission_required"].includes(status)) {
      const statusMessage = {
        verified: "Your provider verification is complete. Your account is verified.",
        under_review: "Your application is under review.",
        pending: "Your application has been submitted and is pending review."
      };
      notice.textContent = statusMessage[status] || "A verification request already exists for this account.";
      form.hidden = true;
      return;
    }

    notice.classList.add("verification-notice-resubmit");
    notice.innerHTML = status === "rejected"
      ? `<strong>Application rejected:</strong> ${escapeHTML(verification.adminRemarks || "Update your application and resubmit it for review.")}`
      : `<strong>Changes requested:</strong> ${escapeHTML(verification.adminRemarks || "Update your application and submit it for review.")}`;
    const personal = verification.personalDetails || {};
    const business = verification.businessDetails || {};
    const identity = verification.identityVerification || {};
    const skill = verification.skillVerification || {};
    const attachments = verification.attachments || {};
    getField("fullName").value = personal.fullName || provider.name || "";
    getField("email").value = personal.email || provider.email || "";
    getField("mobile").value = personal.mobile || provider.phone || "";
    getField("businessName").value = business.businessName || provider.business || "";
    getField("address").value = business.address || "";
    getField("city").value = business.city || "";
    getField("yearsExperience").value = business.yearsExperience ?? provider.experience ?? "";
    getField("businessDescription").value = business.description || provider.description || "";
    getField("professionalSkills").value = business.skills || provider.skills
      || (Array.isArray(business.services) ? business.services.join(", ") : "");
    renderCategories(business.category || provider.category || provider.service || "");
    getField("documentType").value = identity.documentType || "";
    getField("expiryDate").value = identity.expiryDate || "";
    restoreFile("profilePicture", attachments.profilePicture, document.getElementById("profileFile"), "profilePreview");
    restoreFile("identityDocument", attachments.identityDocument, document.getElementById("identityFile"), "identityPreview");
    (skill.methods || []).forEach(method => {
      const checkbox = form.querySelector(`input[name="method"][value="${method}"]`);
      if (checkbox) checkbox.checked = true;
    });
    updateEvidenceSections();
    const storedCertificates = Array.isArray(attachments.certificates) ? attachments.certificates : [];
    (skill.certificates || []).forEach((item, index) => addCertificate(item, storedCertificates[index]));
    if (skill.experience) {
      document.getElementById("skillExperienceYears").value = skill.experience.years ?? "";
      document.getElementById("previousWork").value = skill.experience.previousWorkDescription || "";
      document.getElementById("references").value = (skill.experience.references || []).join("\n");
      document.getElementById("referencesPublic").checked = skill.experience.referencesPublic === true;
      const photos = Array.isArray(skill.experience.workPhotos) ? skill.experience.workPhotos : [];
      const storedPhotos = Array.isArray(attachments.experiencePhotos) ? attachments.experiencePhotos : [];
      photos.forEach((item, index) => addExperiencePhoto(item, storedPhotos[index]));
    }
    const storedPortfolio = Array.isArray(attachments.portfolio) ? attachments.portfolio : [];
    (skill.portfolio || []).forEach((item, index) => addPortfolio(item, storedPortfolio[index]));
    categorySuggestion(business.category);
  }

  try {
    await loadApplication();
    refreshIcons();
  } catch (error) {
    console.error("Could not load provider verification:", error);
    notice.textContent = "Your verification application could not be loaded. Please try again later.";
    toast(error.message || "Could not load your verification application.", "error");
  }
  window.addEventListener("beforeunload", () => {
    previewUrls.forEach(url => URL.revokeObjectURL(url));
  });
}
