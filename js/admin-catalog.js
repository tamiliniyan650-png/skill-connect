import { initShell, toast } from "./app.js";
import { requireAdmin } from "./guards.js";
import { db } from "./firebase-config.js";
import {
  addDoc, collection, deleteDoc, doc, getDocs, onSnapshot, query,
  serverTimestamp, updateDoc, where, writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { errorMessage, escapeHtml, paginate, renderPager } from "./admin-ui.js";

const PAGE_SIZE = 10;
const state = { categories: [], providers: [], page: 1 };
const STANDARD_CATEGORIES = [
  "Electrical", "Plumbing", "Carpentry", "Cleaning", "Tutoring",
  "Beauty", "Photography", "Automotive", "Home improvement", "Other"
];
const $ = id => document.getElementById(id);

function message(text, isError = false) {
  const element = $("categoryMessage");
  if (!element) return;
  element.textContent = text;
  element.classList.toggle("is-error", isError);
}

function fail(error, operation) {
  console.error(`Could not ${operation}:`, error);
  message(errorMessage(error, operation), true);
  toast(errorMessage(error, operation), "error");
}

function statusBadge(status) {
  const value = String(status || "PENDING");
  const className = value.toLowerCase().includes("approved") || value === "ACTIVE"
    ? "success" : value.toLowerCase().includes("pending") ? "warning" : "danger";
  return `<span class="badge badge-${className}">${escapeHtml(value.replaceAll("_", " "))}</span>`;
}

function openCategory(category) {
  const form = $("categoryForm");
  form.reset();
  form.elements.id.value = category?.id || "";
  form.elements.name.value = category?.name || "";
  form.elements.description.value = category?.description || "";
  form.elements.commission.value = category?.commission ?? 10;
  form.elements.verificationSuggestions.value = category?.verificationSuggestions || "";
  form.elements.active.checked = category ? category.active === true : true;
  $("categoryDialogTitle").textContent = category ? "Edit category" : "Add category";
  $("categoryFormError").textContent = "";
  $("categoryDialog").showModal();
  form.elements.name.focus();
}

function categoryRows() {
  const queryText = $("categorySearch").value.trim().toLowerCase();
  const activeFilter = $("categoryStatus").value;
  const filtered = state.categories.filter(category => {
    const active = category.active === true;
    return (!queryText || `${category.name} ${category.description || ""} ${category.verificationSuggestions || ""}`.toLowerCase().includes(queryText))
      && (!activeFilter || (active ? "active" : "inactive") === activeFilter);
  });
  const result = paginate(filtered, state.page, PAGE_SIZE);
  state.page = result.page;
  $("categoryTable").innerHTML = result.items.length ? `
    <table><thead><tr><th>Name</th><th>Commission</th><th>Providers</th><th>Status</th><th>Verification guidance</th><th>Actions</th></tr></thead>
    <tbody>${result.items.map(category => {
      const count = state.providers.filter(provider =>
        provider.category === category.name || provider.service === category.name).length;
      const guidance = category.verificationSuggestions || "Not set";
      return `<tr>
        <td><strong>${escapeHtml(category.name)}</strong><small class="table-subtext">${escapeHtml(category.description || "")}</small></td>
        <td>${escapeHtml(category.commission ?? 0)}%</td><td>${count}</td>
        <td>${statusBadge(category.active ? "ACTIVE" : "INACTIVE")}</td>
        <td class="guidance-cell">${escapeHtml(guidance)}</td>
        <td class="action-cell">
          <button class="btn btn-sm btn-outline" type="button" data-edit-category="${escapeHtml(category.id)}">Edit</button>
          <button class="btn btn-sm btn-danger" type="button" data-delete-category="${escapeHtml(category.id)}" ${count ? "disabled title='This category is used by provider profiles'" : ""}>Delete</button>
        </td></tr>`;
    }).join("")}</tbody></table>` : '<div class="empty-state">No categories match these filters. Add a category to make it available to providers.</div>';
  renderPager($("categoryPager"), result.page, result.pageCount, next => { state.page = next; categoryRows(); });
}

function renderCategories() {
  categoryRows();
}

function listen(collectionName, onUpdate) {
  return onSnapshot(collection(db, collectionName), snapshot => {
    onUpdate(snapshot.docs.map(item => ({ ...item.data(), id: item.id })));
    renderCategories();
  }, error => fail(error, `load ${collectionName}`));
}

const session = await requireAdmin();
if (session) {
  initShell("Administrator");
  if (!db) {
    message("Firebase is not configured; these modules require Firestore.", true);
  } else {
    $("addCategory").onclick = () => openCategory();
    $("addStandardCategories").onclick = async event => {
      const button = event.currentTarget;
      const existingNames = new Set(state.categories.map(item => String(item.name || "").trim().toLowerCase()));
      const missingNames = STANDARD_CATEGORIES.filter(name => !existingNames.has(name.toLowerCase()));
      if (!missingNames.length) {
        message("All standard categories already exist.");
        return;
      }
      button.disabled = true;
      try {
        const batch = writeBatch(db);
        missingNames.forEach(name => {
          batch.set(doc(collection(db, "categories")), {
            name,
            description: "",
            commission: 10,
            verificationSuggestions: "",
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        });
        await batch.commit();
        message(`${missingNames.length} standard categor${missingNames.length === 1 ? "y" : "ies"} added and activated.`);
        toast("Standard categories added.", "success");
      } catch (error) {
        fail(error, "add standard categories");
      } finally {
        button.disabled = false;
      }
    };
    $("categorySearch").oninput = () => { state.page = 1; renderCategories(); };
    $("categoryStatus").onchange = () => { state.page = 1; renderCategories(); };
    $("categoryTable").onclick = async event => {
      const edit = event.target.closest("[data-edit-category]");
      if (edit) return openCategory(state.categories.find(item => item.id === edit.dataset.editCategory));
      const remove = event.target.closest("[data-delete-category]");
      if (!remove || remove.disabled) return;
      const category = state.categories.find(item => item.id === remove.dataset.deleteCategory);
      if (!category || !window.confirm(`Delete "${category.name}"? This cannot be undone.`)) return;
      try {
        const [providersByCategory, providersByLegacyService, applications] = await Promise.all([
          getDocs(query(collection(db, "providers"), where("category", "==", category.name))),
          getDocs(query(collection(db, "providers"), where("service", "==", category.name))),
          getDocs(query(collection(db, "verificationRequests"), where("businessDetails.category", "==", category.name)))
        ]);
        if (!providersByCategory.empty || !providersByLegacyService.empty || !applications.empty) {
          throw new Error("This category is still used by a provider profile or verification request.");
        }
        await deleteDoc(doc(db, "categories", category.id));
        message("Category deleted.");
        toast("Category deleted.", "success");
      } catch (error) { fail(error, "delete category"); }
    };
    $("categoryForm").onsubmit = async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const error = $("categoryFormError");
      const id = form.elements.id.value;
      const name = form.elements.name.value.trim();
      const description = form.elements.description.value.trim();
      const verificationSuggestions = form.elements.verificationSuggestions.value.trim();
      const commission = Number(form.elements.commission.value);
      if (name.length < 2 || name.length > 80 || !Number.isFinite(commission) || commission < 0 || commission > 100) {
        error.textContent = "Enter a category name (2–80 characters) and a commission from 0 to 100%.";
        return;
      }
      if (state.categories.some(item => item.id !== id && String(item.name || "").toLowerCase() === name.toLowerCase())) {
        error.textContent = "A category with this name already exists.";
        return;
      }
      const data = { name, description, commission, verificationSuggestions, active: form.elements.active.checked, updatedAt: serverTimestamp() };
      try {
        if (id) {
          const previous = state.categories.find(item => item.id === id);
          if (previous && previous.name !== name) {
            const [providersByCategory, providersByService, applications] = await Promise.all([
              getDocs(query(collection(db, "providers"), where("category", "==", previous.name))),
              getDocs(query(collection(db, "providers"), where("service", "==", previous.name))),
              getDocs(query(collection(db, "verificationRequests"), where("businessDetails.category", "==", previous.name)))
            ]);
            const assignedProviders = new Map([
              ...providersByCategory.docs.map(item => [item.id, item]),
              ...providersByService.docs.map(item => [item.id, item])
            ]);
            if (assignedProviders.size + applications.size > 499) {
              throw new Error("This category has too many linked records to rename in one Firestore batch. Reassign records in smaller groups first.");
            }
            const batch = writeBatch(db);
            batch.update(doc(db, "categories", id), data);
            assignedProviders.forEach(item => {
              const provider = item.data();
              if (provider.approvalStatus === "approved" && provider.verificationStatus === "verified") {
                batch.update(item.ref, {
                  ...(provider.category === previous.name ? { category: name } : {}),
                  ...(provider.service === previous.name ? { service: name } : {})
                });
              }
            });
            applications.docs.forEach(item => {
              const businessDetails = item.data().businessDetails;
              batch.update(item.ref, { businessDetails: { ...businessDetails, category: name } });
            });
            await batch.commit();
          } else {
            await updateDoc(doc(db, "categories", id), data);
          }
          toast("Category updated.", "success");
        } else {
          await addDoc(collection(db, "categories"), { ...data, createdAt: serverTimestamp() });
          toast("Category added.", "success");
        }
        $("categoryDialog").close();
        message("Category changes saved.");
      } catch (saveError) {
        error.textContent = errorMessage(saveError, "save category");
        fail(saveError, "save category");
      }
    };
    document.querySelectorAll("[data-close-dialog]").forEach(button => button.onclick = () => $("categoryDialog").close());
    listen("categories", rows => { state.categories = rows.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))); });
    listen("providers", rows => { state.providers = rows; });
  }
}
