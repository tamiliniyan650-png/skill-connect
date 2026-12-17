import { db } from "./firebase-config.js";
import {
  collection,
  getDocs,
  onSnapshot,
  query,
  where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

function requireDb() {
  if (!db) throw new Error("Firebase is not initialized. Check js/firebase-config.js.");
}

function mapCategories(snapshot) {
  return snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
    .sort((left, right) => String(left.name || "").localeCompare(String(right.name || "")));
}

export async function listCategories({ activeOnly = false } = {}) {
  requireDb();
  const categories = collection(db, "categories");
  const result = await getDocs(activeOnly
    ? query(categories, where("active", "==", true))
    : categories);
  return mapCategories(result);
}

export function watchCategories(onUpdate, onError = console.error, { activeOnly = false } = {}) {
  requireDb();
  const categories = collection(db, "categories");
  const target = activeOnly
    ? query(categories, where("active", "==", true))
    : categories;
  return onSnapshot(target, snapshot => onUpdate(mapCategories(snapshot)), onError);
}
