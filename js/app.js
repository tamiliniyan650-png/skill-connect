import { auth, firebaseEnabled } from "./firebase-config.js";
import "./chatbot-ui.js";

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
export async function signOut() {
  try {
    if (auth?.currentUser) {
      const { signOut: firebaseSignOut } = await import(
        "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js"
      );
      await firebaseSignOut(auth);
    }
    localStorage.removeItem("skillconnect_session");
    location.href = "../index.html";
  } catch (error) {
    console.error("Could not sign out of Firebase Authentication:", error);
    toast("Sign out could not be completed. Please try again.", "error");
  }
}
export function seedIfNeeded() {
  // Provider records live in Firestore. Discard legacy local/demo entries.
  localStorage.removeItem("skillconnect_providers");
  if (!localStorage.getItem("skillconnect_wishlist")) localStorage.setItem("skillconnect_wishlist","[]");
}
export function read(key){ try{return JSON.parse(localStorage.getItem(key)||"[]")}catch{return[]} }
export function write(key,value){ localStorage.setItem(key,JSON.stringify(value)); }
export function statusBadge(status){
  const value=String(status).toLowerCase();
  const cls=value.includes("complete")||value.includes("approved")||value.includes("accepted")||value==="earned"||value==="paid"?"success":value.includes("pending")||value.includes("progress")||value==="processing"?"warning":"danger";
  return `<span class="badge badge-${cls}">${status}</span>`;
}
export function initShell(role="Customer"){
  seedIfNeeded(); refreshIcons();
  document.querySelectorAll("[data-signout]").forEach(el=>el.addEventListener("click",signOut));
  const mobileBtn=document.querySelector("[data-menu]");
  mobileBtn?.addEventListener("click",()=>document.querySelector(".sidebar")?.classList.toggle("open"));
  setupSettingsNavigation();
  const session=getSession();
  document.querySelectorAll("[data-user-name]").forEach(el=>el.textContent=session?.name||role);
  if (role === "Customer" || role === "Service Provider") {
    setupNotificationBell(session);
  }
}

function setupSettingsNavigation() {
  const nav = document.querySelector(".sidebar-nav");
  if (!nav) return;
  const href = "settings.html";
  let link = [...nav.querySelectorAll("a")].find(item =>
    item.getAttribute("href")?.endsWith("/settings.html")
      || item.getAttribute("href") === href
      || item.getAttribute("href")?.endsWith("settings.html"));
  if (!link) {
    link = document.createElement("a");
    link.href = href;
    link.innerHTML = '<i data-lucide="settings-2"></i><span>Settings</span>';
    nav.appendChild(link);
  }
  const isSettingsPage = location.pathname.toLowerCase().endsWith("/settings.html");
  link.classList.toggle("active", isSettingsPage);
  if (isSettingsPage) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
  refreshIcons();
}

function setupNotificationBell(session) {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  let bell = topbar.querySelector("[data-notification-bell]")
    || topbar.querySelector('a.icon-button[href$="notifications.html"]');
  if (!bell) {
    bell = document.createElement("a");
    bell.className = "icon-button notification-bell";
    bell.dataset.notificationBell = "";
    bell.href = "notifications.html";
    bell.setAttribute("aria-label", "Notifications");
    bell.innerHTML = '<i data-lucide="bell"></i><span class="notification-badge" data-notification-badge hidden>0</span>';
    const signout = topbar.querySelector("[data-signout]");
    if (signout) topbar.insertBefore(bell, signout);
    else topbar.appendChild(bell);
  } else {
    bell.dataset.notificationBell = "";
    if (!bell.querySelector("[data-notification-badge]")) {
      const badge = document.createElement("span");
      badge.className = "notification-badge";
      badge.dataset.notificationBadge = "";
      badge.hidden = true;
      badge.textContent = "0";
      bell.appendChild(badge);
    }
  }
  refreshIcons();
  if (!session?.uid) return;
  let unsubscribe = () => {};
  let disposed = false;
  const cleanup = () => {
    disposed = true;
    unsubscribe();
  };
  window.addEventListener("pagehide", cleanup, { once: true });
  import("./notifications.js").then(({ watchFirestoreNotifications }) => {
    if (disposed) return;
    unsubscribe = watchFirestoreNotifications(session.uid, notifications => {
      const unread = notifications.filter(item => !item.read).length;
      const badge = bell.querySelector("[data-notification-badge]");
      if (!badge) return;
      badge.textContent = unread > 99 ? "99+" : String(unread);
      badge.hidden = unread === 0;
    }, error => console.error("Could not watch notification count:", error));
    if (disposed) unsubscribe();
  }).catch(error => console.error("Could not initialize notification bell:", error));
}
export function firebaseStatus() { return firebaseEnabled ? "Firebase connected" : "Demo mode - add Firebase config"; }
