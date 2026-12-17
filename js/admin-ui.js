export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

export function displayDate(value) {
  if (!value) return "—";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function paginate(items, page, pageSize) {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = Math.min(Math.max(1, page), pageCount);
  const start = (currentPage - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: currentPage,
    pageCount,
    total: items.length
  };
}

export function renderPager(container, page, pageCount, onChange) {
  container.innerHTML = `
    <button class="btn btn-outline btn-sm" type="button" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Previous</button>
    <span>Page ${page} of ${pageCount}</span>
    <button class="btn btn-outline btn-sm" type="button" data-page="${page + 1}" ${page >= pageCount ? "disabled" : ""}>Next</button>`;
  container.onclick = event => {
    const button = event.target.closest("[data-page]");
    if (button && !button.disabled) onChange(Number(button.dataset.page));
  };
}

export function errorMessage(error, operation) {
  if (error?.code === "permission-denied") {
    return `Firestore denied the request to ${operation}. Confirm your administrator account and the published security rules.`;
  }
  if (error?.code === "unavailable" || error?.code === "deadline-exceeded") {
    return `Firestore is temporarily unreachable; could not ${operation}. Check your connection and try again.`;
  }
  return error?.message || `Could not ${operation}. Please try again.`;
}
