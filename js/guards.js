import { getSession, setSession, toast } from "./app.js";
import { auth, db } from "./firebase-config.js";
import { getProvider } from "./providers.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

async function getAuthenticatedUser() {
  await auth.authStateReady();
  return auth.currentUser;
}

function showAdminError(message) {
  document.documentElement.style.visibility = "visible";
  const main = document.createElement("main");
  main.style.cssText = "max-width:650px;margin:100px auto;padding:30px;font-family:Arial,sans-serif;text-align:center";

  const heading = document.createElement("h2");
  heading.textContent = "SkillConnect Admin Access";
  const details = document.createElement("p");
  details.style.color = "#c0392b";
  details.textContent = message;
  const login = document.createElement("a");
  login.href = "../login.html";
  login.textContent = "Return to Login";
  const dashboard = document.createElement("a");
  dashboard.href = "dashboard.html";
  dashboard.textContent = "Try Admin Dashboard";

  main.append(heading, details, login, document.createElement("br"), document.createElement("br"), dashboard);
  document.body.replaceChildren(main);
}

export async function requireAdmin() {
  try {
    if (!auth || !db) {
      throw new Error("Firebase is not initialized. Check firebase-config.js.");
    }

    const user = await getAuthenticatedUser();

    if (!user) {
      location.href = "../login.html";
      return null;
    }

    const profileRef = doc(db, "users", user.uid);
    const profileSnapshot = await getDoc(profileRef);

    if (!profileSnapshot.exists()) {
      throw new Error("Admin user profile was not found in Firestore.");
    }

    const profile = profileSnapshot.data();
    const role = String(profile.role || "").trim().toLowerCase();

    if (!["admin", "administrator"].includes(role)) {
      throw new Error(
        "Your account does not have admin permission. Check users/" +
        user.uid + " and set role to admin."
      );
    }

    const adminSession = {
      uid: user.uid,
      name: profile.name || profile.fullName || user.displayName || user.email,
      email: user.email,
      role: "Administrator"
    };

    try {
      setSession(adminSession);
    } catch (error) {
      console.error("Could not save the admin UI session:", error);
    }
    document.documentElement.style.visibility = "visible";

    return adminSession;

  } catch (error) {
    console.error("Admin authentication error:", error);
    showAdminError(error?.message || "Admin verification failed.");
    return null;
  }
}


export function requireAuth(allowedRoles = []) {
  const session = getSession();
  if (!session) {
    location.href = "/login.html";
    return null;
  }
  if (allowedRoles.length && !allowedRoles.includes(session.role)) {
    location.href = "/login.html";
    return null;
  }

  const providerPage = location.pathname.toLowerCase().includes("/provider/");
  const verificationPage = location.pathname.toLowerCase().endsWith("/provider/verification.html");
  const providerDashboard = location.pathname.toLowerCase().endsWith("/provider/dashboard.html");
  const providerSettings = location.pathname.toLowerCase().endsWith("/provider/settings.html");
  if (providerPage && session.role === "Service Provider" && !verificationPage && !providerDashboard
    && !providerSettings
    && session.approvalStatus !== "approved") {
    location.href = "verification.html";
    return null;
  }
  if (providerPage && session.role === "Service Provider" && !verificationPage && !providerDashboard
    && !providerSettings) {
    document.documentElement.style.visibility = "hidden";
    getProvider(session.uid).then(provider => {
      if (provider?.approvalStatus !== "approved") {
        setSession({ ...session, approvalStatus: provider?.approvalStatus || "pending" });
        location.href = "verification.html";
        return;
      }
      document.documentElement.style.visibility = "";
    }).catch(error => {
      console.error("Could not verify provider approval:", error);
      toast("Provider approval could not be verified. Please try again.", "error");
      location.href = "verification.html";
    });
  }
  return session;
}

export async function requireApprovedProvider(session) {
  if (!session || session.role !== "Service Provider") return false;
  try {
    const provider = await getProvider(session.uid);
    if (provider?.approvalStatus === "approved") return true;
    location.href = "verification.html";
    return false;
  } catch (error) {
    console.error("Could not verify provider approval:", error);
    toast("Provider approval could not be verified. Please try again.", "error");
    location.href = "verification.html";
    return false;
  }
}
