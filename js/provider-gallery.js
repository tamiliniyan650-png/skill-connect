import { auth, db } from "./firebase-config.js";
import { compressImageToJpeg } from "./image-utils.js";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const PROJECT_LIMITS = Object.freeze({
  sourceImageBytes: 25 * 1024 * 1024,
  imageBytes: 200 * 1024,
  imageDataUrlBytes: 280000,
  serializedDocumentBytes: 850 * 1024
});

function requireDb() {
  if (!db) throw new Error("Firebase is not initialized. Check js/firebase-config.js.");
}

function authenticatedUser() {
  requireDb();
  if (!auth) throw new Error("Firebase Authentication is not initialized. Check js/firebase-config.js.");
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();
      if (user) resolve(user);
      else reject(new Error("Please sign in again to use the project gallery."));
    }, error => {
      unsubscribe();
      reject(error);
    });
  });
}

async function currentUserFor(uid) {
  const user = await authenticatedUser();
  if (user.uid !== uid) throw new Error("Sign in again before changing your project gallery.");
  return user;
}

function galleryPath(uid) {
  return collection(db, "providerGallery", uid, "projects");
}

function mapProjects(snapshot) {
  return snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
    .sort((left, right) => String(right.completedAt || "").localeCompare(String(left.completedAt || "")));
}

export async function listOwnerProjects(uid) {
  await currentUserFor(uid);
  const result = await getDocs(galleryPath(uid));
  return mapProjects(result);
}

export async function listPublicProjects(uid) {
  await authenticatedUser();
  const result = await getDocs(query(
    galleryPath(uid),
    where("visibility", "==", "public")
  ));
  return mapProjects(result);
}

function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Could not read ${file.name}. Select the image again.`));
    });
    reader.addEventListener("error", () => reject(new Error(`Could not read ${file.name}. Select the image again.`)));
    reader.readAsDataURL(file);
  });
}

export async function prepareProjectImage(file) {
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPG, PNG, or WebP project photograph.");
  }
  if (file.size < 1 || file.size > PROJECT_LIMITS.sourceImageBytes) {
    throw new Error(`${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MiB. Project images must be smaller than 25 MiB before compression.`);
  }
  const blob = await compressImageToJpeg(file, {
    maxDimension: 1600,
    initialQuality: 0.86,
    targetBytes: 160 * 1024,
    maxBytes: PROJECT_LIMITS.imageBytes
  });
  const dataUrl = await readDataUrl(new File([blob], file.name, { type: blob.type }));
  const encodedBytes = new TextEncoder().encode(dataUrl).byteLength;
  if (blob.size > PROJECT_LIMITS.imageBytes || encodedBytes > PROJECT_LIMITS.imageDataUrlBytes) {
    throw new Error(`${file.name} is ${(encodedBytes / 1024).toFixed(1)} KiB as Base64 after compression; the per-project limit is 273.4 KiB. Choose a smaller image or crop.`);
  }
  return {
    dataUrl,
    imageSizeBytes: blob.size,
    originalSizeBytes: file.size,
    encodedBytes
  };
}

function normalizeProjectFields(fields, imageDataUrl, imageSizeBytes) {
  const title = String(fields.title || "").trim();
  const description = String(fields.description || "").trim();
  const category = String(fields.category || "").trim();
  const completedAt = String(fields.completedAt || "").trim();
  const visibility = fields.visibility === "private" ? "private" : "public";
  if (!title || title.length > 120) throw new Error("Enter a project title of 1–120 characters.");
  if (description.length > 1200) throw new Error("Project descriptions must be 1,200 characters or fewer.");
  if (!category || category.length > 100) throw new Error("Choose a project category.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(completedAt)) throw new Error("Choose the project completion date.");
  if (typeof imageDataUrl !== "string" || imageDataUrl.length > PROJECT_LIMITS.imageDataUrlBytes) {
    throw new Error("Select a supported project photograph that fits within the 273.4 KiB encoded limit.");
  }
  if (!Number.isInteger(imageSizeBytes) || imageSizeBytes < 1 || imageSizeBytes > PROJECT_LIMITS.imageBytes) {
    throw new Error("The compressed project photograph must be no larger than 200 KiB.");
  }
  return {
    providerId: fields.providerId,
    title,
    description,
    category,
    imageDataUrl,
    imageSizeBytes,
    completedAt,
    visibility
  };
}

function checkDocumentSize(project) {
  const sample = {
    ...project,
    createdAt: "firestore-timestamp",
    updatedAt: "firestore-timestamp"
  };
  const bytes = new TextEncoder().encode(JSON.stringify(sample)).byteLength;
  if (bytes > PROJECT_LIMITS.serializedDocumentBytes) {
    throw new Error(`This project would use ${(bytes / 1024).toFixed(1)} KiB. The safe Firestore document limit is 850 KiB; choose a smaller image or shorter description.`);
  }
}

function explainWriteError(error, operation) {
  if (error.code === "permission-denied") {
    return new Error(`Firestore denied ${operation}. Confirm that you are signed in as this provider and that the published rules allow this gallery action.`);
  }
  if (error.code === "unavailable" || error.code === "deadline-exceeded") {
    return new Error(`Could not ${operation} because Firestore is temporarily unreachable. Check your connection and try again.`);
  }
  if (error.code === "resource-exhausted") {
    return new Error(`Could not ${operation} because the project document exceeds Firestore's size limit.`);
  }
  return new Error(error.message || `Could not ${operation}. Please try again.`);
}

export async function createProviderProject(uid, fields, preparedImage) {
  currentUserFor(uid);
  const project = normalizeProjectFields({ ...fields, providerId: uid }, preparedImage?.dataUrl, preparedImage?.imageSizeBytes);
  checkDocumentSize(project);
  try {
    const result = await addDoc(galleryPath(uid), {
      ...project,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    return result.id;
  } catch (error) {
    console.error("Could not save provider gallery project:", error);
    throw explainWriteError(error, "save this project");
  }
}

export async function updateProviderProject(uid, projectId, fields, preparedImage, existingProject) {
  currentUserFor(uid);
  if (!existingProject || existingProject.providerId !== uid) {
    throw new Error("This project does not belong to the signed-in provider.");
  }
  const imageDataUrl = preparedImage?.dataUrl || existingProject.imageDataUrl;
  const imageSizeBytes = preparedImage?.imageSizeBytes || existingProject.imageSizeBytes;
  const project = normalizeProjectFields({ ...fields, providerId: uid }, imageDataUrl, imageSizeBytes);
  checkDocumentSize(project);
  try {
    await updateDoc(doc(db, "providerGallery", uid, "projects", projectId), {
      ...project,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    console.error("Could not update provider gallery project:", error);
    throw explainWriteError(error, "update this project");
  }
}

export async function deleteProviderProject(uid, projectId) {
  currentUserFor(uid);
  try {
    await deleteDoc(doc(db, "providerGallery", uid, "projects", projectId));
  } catch (error) {
    console.error("Could not delete provider gallery project:", error);
    throw explainWriteError(error, "delete this project");
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

if (location.pathname.toLowerCase().endsWith("/provider/dashboard.html")) {
  const { requireAuth } = await import("./guards.js");
  const { refreshIcons, toast } = await import("./app.js");
  const session = requireAuth(["Service Provider"]);
  const gallery = document.getElementById("providerGallery");
  if (session && gallery) {
    const grid = document.getElementById("providerGalleryGrid");
    const dialog = document.getElementById("projectDialog");
    const form = document.getElementById("projectForm");
    const fileInput = document.getElementById("projectImage");
    const preview = document.getElementById("projectImagePreview");
    const imageInfo = document.getElementById("projectImageInfo");
    const imageError = document.getElementById("projectImageError");
    const saveButton = document.getElementById("saveProjectButton");
    let projects = [];
    let editingProject = null;
    let preparedImage = null;
    let invalidImageSelection = false;
    let imageSelectionId = 0;

    function showGalleryMessage(message, type = "info") {
      const notice = document.getElementById("galleryNotice");
      notice.textContent = message;
      notice.dataset.type = type;
      notice.hidden = !message;
    }

    function renderProjects() {
      if (!projects.length) {
        grid.innerHTML = '<div class="gallery-empty"><i data-lucide="images"></i><strong>No projects yet</strong><span>Add completed work to showcase it on your public profile.</span></div>';
      } else {
        grid.innerHTML = projects.map(project => `
          <article class="project-card">
            <img class="project-card-image" src="${escapeHtml(project.imageDataUrl)}" alt="${escapeHtml(project.title)}">
            <div class="project-card-body">
              <div class="project-card-heading"><span class="badge">${escapeHtml(project.category)}</span><span class="project-visibility">${project.visibility === "private" ? "Private" : "Public"}</span></div>
              <h3>${escapeHtml(project.title)}</h3>
              <p>${escapeHtml(project.description || "No description provided.")}</p>
              <time datetime="${escapeHtml(project.completedAt)}">Completed ${escapeHtml(project.completedAt)}</time>
              <div class="project-card-actions"><button class="btn btn-outline btn-sm" type="button" data-project-action="edit" data-project-id="${escapeHtml(project.id)}">Edit</button><button class="btn btn-outline btn-sm project-delete" type="button" data-project-action="delete" data-project-id="${escapeHtml(project.id)}">Delete</button></div>
            </div>
          </article>`).join("");
      }
      refreshIcons();
    }

    function showImagePreview(dataUrl, message = "") {
      if (dataUrl) {
        preview.src = dataUrl;
        preview.hidden = false;
      } else {
        preview.removeAttribute("src");
        preview.hidden = true;
      }
      imageInfo.textContent = message;
    }

    function openProjectDialog(project = null) {
      imageSelectionId += 1;
      editingProject = project;
      preparedImage = null;
      invalidImageSelection = false;
      form.reset();
      fileInput.value = "";
      imageError.textContent = "";
      document.getElementById("projectDialogTitle").textContent = project ? "Edit project" : "Add a new project";
      saveButton.textContent = project ? "Save changes" : "Publish project";
      if (project) {
        form.elements.title.value = project.title || "";
        form.elements.description.value = project.description || "";
        form.elements.category.value = project.category || "";
        form.elements.completedAt.value = project.completedAt || "";
        form.elements.visibility.checked = project.visibility !== "private";
        showImagePreview(project.imageDataUrl, "Current published photograph. Choose a new image to replace it.");
      } else {
        form.elements.visibility.checked = true;
        showImagePreview("", "A project photograph is required. Images are resized and compressed before saving.");
      }
      dialog.showModal();
    }

    async function refreshProjects() {
      try {
        projects = await listOwnerProjects(session.uid);
        renderProjects();
        showGalleryMessage("");
      } catch (error) {
        console.error("Could not load provider gallery:", error);
        showGalleryMessage(error.message || "Your projects could not be loaded. Please try again.", "error");
      }
    }

    document.getElementById("addProjectButton").addEventListener("click", () => openProjectDialog());
    document.getElementById("cancelProjectButton").addEventListener("click", () => dialog.close());
    document.getElementById("closeProjectDialog").addEventListener("click", () => dialog.close());
    document.getElementById("replaceProjectImageButton").addEventListener("click", () => {
      imageSelectionId += 1;
      fileInput.value = "";
      preparedImage = null;
      invalidImageSelection = false;
      imageError.textContent = "";
      if (editingProject) {
        showImagePreview(editingProject.imageDataUrl, "Current published photograph. Choose a new image to replace it.");
      } else {
        showImagePreview("", "A project photograph is required. Images are resized and compressed before saving.");
      }
    });

    fileInput.addEventListener("change", async () => {
      const selectionId = ++imageSelectionId;
      const file = fileInput.files?.[0];
      preparedImage = null;
      invalidImageSelection = false;
      imageError.textContent = "";
      if (!file) return;
      saveButton.disabled = true;
      imageInfo.textContent = `${file.name}: ${(file.size / 1024).toFixed(1)} KiB selected; compressing…`;
      try {
        const result = await prepareProjectImage(file);
        if (selectionId !== imageSelectionId) return;
        preparedImage = result;
        showImagePreview(
          preparedImage.dataUrl,
          `${file.name}: ${(preparedImage.originalSizeBytes / 1024).toFixed(1)} KiB original → ${(preparedImage.imageSizeBytes / 1024).toFixed(1)} KiB compressed, ${(preparedImage.encodedBytes / 1024).toFixed(1)} KiB Base64.`
        );
      } catch (error) {
        if (selectionId !== imageSelectionId) return;
        invalidImageSelection = true;
        imageError.textContent = error.message || "This image could not be prepared.";
        showGalleryMessage(imageError.textContent, "error");
      } finally {
        if (selectionId === imageSelectionId) saveButton.disabled = false;
      }
    });

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (invalidImageSelection) {
        imageError.textContent = "The selected image could not be saved. Remove it or choose a supported image before continuing.";
        return;
      }
      const fields = {
        title: form.elements.title.value,
        description: form.elements.description.value,
        category: form.elements.category.value,
        completedAt: form.elements.completedAt.value,
        visibility: form.elements.visibility.checked ? "public" : "private"
      };
      saveButton.disabled = true;
      try {
        if (editingProject) {
          await updateProviderProject(session.uid, editingProject.id, fields, preparedImage, editingProject);
          toast("Project updated.", "success");
        } else {
          await createProviderProject(session.uid, fields, preparedImage);
          toast("Project added to your gallery.", "success");
        }
        dialog.close();
        await refreshProjects();
      } catch (error) {
        console.error("Could not save provider gallery project:", error);
        imageError.textContent = error.message || "Project could not be saved.";
        showGalleryMessage(imageError.textContent, "error");
      } finally {
        saveButton.disabled = false;
      }
    });

    grid.addEventListener("click", async event => {
      const button = event.target.closest("[data-project-action]");
      if (!button) return;
      const project = projects.find(item => item.id === button.dataset.projectId);
      if (!project) return;
      if (button.dataset.projectAction === "edit") {
        openProjectDialog(project);
        return;
      }
      if (button.dataset.projectAction === "delete"
        && window.confirm(`Delete "${project.title}" from your project gallery? This cannot be undone.`)) {
        button.disabled = true;
        try {
          await deleteProviderProject(session.uid, project.id);
          toast("Project deleted.", "success");
          await refreshProjects();
        } catch (error) {
          console.error("Could not delete provider gallery project:", error);
          showGalleryMessage(error.message || "Project could not be deleted.", "error");
        } finally {
          button.disabled = false;
        }
      }
    });

    refreshProjects();
  }
}
