
import {
  listActiveApprovedProviders,
  listApprovedProviders,
  providerImageUrl
} from "./providers.js";

// Normalize category names before comparing.
export function normalizeCategory(value = "") {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export async function getProviders(filters = {}, { activeOnly = false } = {}) {
  const providers = activeOnly
    ? await listActiveApprovedProviders()
    : await listApprovedProviders();

  let results = providers;

  // Category filter: exact normalized category matching.
  if (filters.category) {
    const selectedCategory = normalizeCategory(filters.category);

    results = selectedCategory
      ? results.filter((provider) =>
          normalizeCategory(provider.category) === selectedCategory
        )
      : [];
  }

  // Search filter.
  if (filters.query) {
    const search = filters.query.trim().toLowerCase();

    results = results.filter((provider) =>
      [
        provider.name,
        provider.business,
        provider.category,
        provider.skills,
        provider.description
      ]
        .join(" ")
        .toLowerCase()
        .includes(search)
    );
  }

  // Location filter.
  if (filters.location) {
    const location = filters.location.trim().toLowerCase();

    results = results.filter((provider) =>
      [
        provider.location,
        provider.city,
        provider.address
      ]
        .join(" ")
        .toLowerCase()
        .includes(location)
    );
  }

  // Rating filter.
  if (filters.rating) {
    results = results.filter(
      (provider) => Number(provider.rating) >= Number(filters.rating)
    );
  }

  // Sorting.
  if (filters.sort === "rating") {
    results.sort((a, b) => Number(b.rating) - Number(a.rating));
  }

  return results;
}

export function providerCard(p) {
  const esc = (value) =>
    String(value || "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));

  const image = providerImageUrl(p) ||
    "https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=600";

  const profilePage = location.pathname.toLowerCase().includes("/customer/")
    ? "provider-details.html"
    : "customer/provider-details.html";
  const profileUrl = `${profilePage}?id=${encodeURIComponent(p.uid)}`;

  return `
    <a class="card provider-card" href="${esc(profileUrl)}">
      <img class="provider-cover" src="${esc(image)}" alt="${esc(p.name)}">

      <div class="card-body">
        <div class="provider-meta">
          <img class="provider-avatar" src="${esc(image)}" alt="">

          <div>
            <div class="provider-name">
              ${esc(p.name)}
              <i class="verified" data-lucide="badge-check" style="width:16px"></i>
            </div>

            <div class="muted" style="font-size:13px">
              ${esc(p.business || "Verified provider")}
            </div>
          </div>
        </div>

        <div style="margin:14px 0">
          <span class="badge">${esc(p.category)}</span>
        </div>

        <div class="stats-row">
          <span>${iconStar()} ${Number(p.rating) || 0}</span>
          <span>
            ${p.experience === null
              ? "Experience not listed"
              : `${p.experience} yrs exp.`}
          </span>
        </div>

        <div style="display:flex;justify-content:flex-end;align-items:center;margin-top:16px">
          <span class="btn btn-sm btn-primary">Book provider</span>
        </div>
      </div>
    </a>
  `;
}

function iconStar() {
  return '<i data-lucide="star" style="width:13px;height:13px;color:#F59E0B"></i>';
}
