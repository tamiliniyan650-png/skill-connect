import { firebaseEnabled } from "./firebase-config.js";

export function icon(name, size = 18) {
  return `<i data-lucide="${name}" style="width:${size}px;height:${size}px"></i>`;
}
export function refreshIcons() {
  if (window.lucide) window.lucide.createIcons();
}
export function toast(message, type = "") {
  let stack = document.querySelector(".toast-stack");
  if (!stack) { stack=document.createElement("div"); stack.className="toast-stack"; document.body.append(stack); }
  const el=document.createElement("div");
  el.className=`toast ${type}`;
  el.textContent=message;
  stack.append(el);
  setTimeout(()=>el.remove(),3500);
}
export function money(value) {
  return new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:0}).format(Number(value||0));
}
export function formatTime(value) {
  const time = String(value ?? "").trim();
  const twelveHour = time.match(/^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i);
  if (twelveHour) {
    return `${String(Number(twelveHour[1])).padStart(2, "0")}:${twelveHour[2]} ${twelveHour[3].toUpperCase()}`;
  }
  const twentyFourHour = time.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!twentyFourHour) return time;
  const hour = Number(twentyFourHour[1]);
  return `${String(hour % 12 || 12).padStart(2, "0")}:${twentyFourHour[2]} ${hour < 12 ? "AM" : "PM"}`;
}
function timeInMinutes(value) {
  const match = String(value || "").match(/^(0[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/);
  if (!match) return null;
  return ((Number(match[1]) % 12) + (match[3] === "PM" ? 12 : 0)) * 60 + Number(match[2]);
}
export function getTimeSlotRange(value) {
  const item = typeof value === "string" ? { slot: value } : value || {};
  const labelRange = String(item.slot || "").match(/^\s*((?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:AM|PM))\s*[-–—]\s*((?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:AM|PM))\s*$/i);
  let start = formatTime(item.start || labelRange?.[1] || "");
  let end = formatTime(item.end || "");
  if (!end && labelRange && formatTime(labelRange[1]) === start) end = formatTime(labelRange[2]);
  const startMinutes = timeInMinutes(start);
  const endMinutes = timeInMinutes(end);
  return startMinutes !== null && endMinutes !== null && endMinutes > startMinutes
    ? { start, end }
    : null;
}
export function formatTimeRange(start, end) {
  const formattedStart = formatTime(start);
  const formattedEnd = formatTime(end);
  return timeInMinutes(formattedStart) !== null && timeInMinutes(formattedEnd) !== null
    ? `${formattedStart} – ${formattedEnd}`
    : formattedStart;
}
export function weekdayForDate(value) {
  const date = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return "";
  return new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(parsed);
}
export function getSession() {
  try { return JSON.parse(localStorage.getItem("skillconnect_session")) || null; } catch { return null; }
}
export function setSession(user) { localStorage.setItem("skillconnect_session",JSON.stringify(user)); }
export function signOut() { localStorage.removeItem("skillconnect_session"); location.href="../index.html"; }
export function seedIfNeeded() {
  // Provider records live in Firestore. Discard legacy local/demo entries.
  localStorage.removeItem("skillconnect_providers");
  if (!localStorage.getItem("skillconnect_notifications")) localStorage.setItem("skillconnect_notifications","[]");
  if (!localStorage.getItem("skillconnect_wishlist")) localStorage.setItem("skillconnect_wishlist","[]");
}
export function read(key){ try{return JSON.parse(localStorage.getItem(key)||"[]")}catch{return[]} }
export function write(key,value){ localStorage.setItem(key,JSON.stringify(value)); }
export function statusBadge(status){
  const cls=String(status).toLowerCase().includes("complete")||String(status).toLowerCase().includes("approved")||String(status).toLowerCase().includes("accepted")?"success":String(status).toLowerCase().includes("pending")||String(status).toLowerCase().includes("progress")?"warning":"danger";
  return `<span class="badge badge-${cls}">${status}</span>`;
}
export function initShell(role="Customer"){
  seedIfNeeded(); refreshIcons();
  document.querySelectorAll("[data-signout]").forEach(el=>el.addEventListener("click",signOut));
  const mobileBtn=document.querySelector("[data-menu]");
  mobileBtn?.addEventListener("click",()=>document.querySelector(".sidebar")?.classList.toggle("open"));
  const session=getSession();
  document.querySelectorAll("[data-user-name]").forEach(el=>el.textContent=session?.name||role);
}
export function firebaseStatus() { return firebaseEnabled ? "Firebase connected" : "Demo mode - add Firebase config"; }
