import { setSession, toast } from "./app.js";
import { firebaseEnabled, auth, db } from "./firebase-config.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  GoogleAuthProvider,
  signInWithPopup
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

import {
  doc,
  writeBatch,
  getDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

function showFirebaseError(error) {
  console.error("Firebase error:", error.code, error.message);

  const messages = {
    "auth/operation-not-allowed": "This sign-in method is disabled. Enable it in Firebase Console > Authentication > Sign-in method.",
    "auth/email-already-in-use": "This email already has an account. Please sign in instead.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/weak-password": "Choose a stronger password with at least 6 characters.",
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/user-not-found": "No account exists with this email. Please register first.",
    "auth/wrong-password": "Incorrect email or password.",
    "auth/popup-closed-by-user": "The Google sign-in window was closed before completion.",
    "auth/popup-blocked": "Your browser blocked the Google sign-in window. Allow pop-ups and try again.",
    "auth/cancelled-popup-request": "A Google sign-in request is already in progress.",
    "auth/account-exists-with-different-credential": "An account already exists with this email. Sign in using its original method.",
    "auth/unauthorized-domain": "This website domain is not authorized for Google sign-in. Add it in Firebase Authentication settings.",
    "auth/network-request-failed": "Network error. Check your internet connection and try again.",
    "permission-denied": "Firestore denied the profile write. Check that the deployed Firestore rules allow users to create their own profile."
  };

  return messages[error.code] || error.message || "Something went wrong. Check the browser console for details.";
}

function requireFirebase() {
  if (!firebaseEnabled || !auth || !db) {
    throw new Error("Firebase is not initialized. Check js/firebase-config.js.");
  }
}

function normalizeRole(role) {
  const normalizedRole = String(role || "").trim().toLowerCase();
  if (normalizedRole === "admin" || normalizedRole === "administrator") return "Administrator";
  if (normalizedRole === "customer") return "Customer";
  if (normalizedRole === "service provider" || normalizedRole === "provider") return "Service Provider";
  return null;
}

async function saveUserProfile(user, name, email, role) {
  const batch = writeBatch(db);
  batch.set(doc(db, "users", user.uid), {
    uid: user.uid,
    name,
    email,
    role,
    accountStatus: "active",
    createdAt: serverTimestamp()
  });
  if (role === "Service Provider") {
    batch.set(doc(db, "providers", user.uid), {
      uid: user.uid,
      name,
      email,
      approvalStatus: "pending",
      active: true,
      createdAt: serverTimestamp()
    });
  }
  await batch.commit();
}

async function saveProviderProfile(user, name, email) {
  const batch = writeBatch(db);
  batch.set(doc(db, "providers", user.uid), {
    uid: user.uid,
    name,
    email,
    approvalStatus: "pending",
    active: true,
    createdAt: serverTimestamp()
  });
  await batch.commit();
}

function redirectForRole(role) {
  if (role === "Administrator") window.location.href = "admin/dashboard.html";
  else if (role === "Service Provider") window.location.href = "provider/dashboard.html";
  else window.location.href = "customer/dashboard.html";
}

async function completeLogin(user, fallbackEmail = "") {
  const profileSnapshot = await getDoc(doc(db, "users", user.uid));
  if (!profileSnapshot.exists()) {
    const isGoogleUser = user.providerData.some(item => item.providerId === "google.com");
    toast(isGoogleUser
      ? "No SkillConnect profile exists for this Google account. Choose Create account to finish setup."
      : "You are authenticated, but your SkillConnect profile is missing. Contact the administrator.", "error");
    return false;
  }

  const profile = profileSnapshot.data();
  const role = normalizeRole(profile.role);
  if (!role) {
    toast("Your account has no valid role. Contact the administrator.", "error");
    return false;
  }
  let approvalStatus;
  if (role === "Service Provider") {
    let providerSnapshot = await getDoc(doc(db, "providers", user.uid));
    if (!providerSnapshot.exists()) {
      await saveProviderProfile(
        user,
        profile.name || user.displayName || fallbackEmail.split("@")[0],
        user.email || fallbackEmail
      );
      providerSnapshot = await getDoc(doc(db, "providers", user.uid));
    }
    approvalStatus = providerSnapshot.data().approvalStatus || "pending";
  }

  setSession({
    uid: user.uid,
    name: profile.name || profile.fullName || user.displayName || fallbackEmail.split("@")[0],
    email: user.email || fallbackEmail,
    role,
    ...(role === "Service Provider" ? { approvalStatus } : {})
  });
  toast("Logged in successfully.", "success");
  redirectForRole(role);
  return true;
}

// Role picker
document.querySelectorAll(".role-option").forEach(option => {
  option.addEventListener("click", () => {
    document.querySelectorAll(".role-option").forEach(item => item.classList.remove("selected"));
    option.classList.add("selected");
    const roleInput = document.querySelector('[name="role"]');
    if (roleInput) roleInput.value = option.dataset.role;
  });
});

// Registration: create Firebase Authentication account, then Firestore profile.
const registerForm = document.querySelector("#registerForm");
registerForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const formData = new FormData(registerForm);
  const name = String(formData.get("name") || "").trim();
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  const confirmPassword = String(formData.get("confirm") || "");
  const role = String(formData.get("role") || "Customer");

  if (!name || !email || !password) {
    toast("Please complete all required fields.", "error");
    return;
  }
  if (password !== confirmPassword) {
    toast("Passwords do not match.", "error");
    return;
  }
  if (password.length < 6) {
    toast("Password must have at least 6 characters.", "error");
    return;
  }
  if (!["Customer", "Service Provider"].includes(role)) {
    toast("Invalid account role.", "error");
    return;
  }

  const submitButton = registerForm.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    requireFirebase();

    const credential = await createUserWithEmailAndPassword(auth, email, password);
    const user = credential.user;

    await saveUserProfile(user, name, email, role);

    setSession({
      uid: user.uid,
      name,
      email,
      role,
      ...(role === "Service Provider" ? { approvalStatus: "pending" } : {})
    });
    toast(role === "Service Provider"
      ? "Your registration is waiting for admin approval."
      : "Account created and saved successfully.", "success");

    window.location.href = role === "Service Provider"
      ? "provider/verification.html"
      : "customer/dashboard.html";
  } catch (error) {
    toast(showFirebaseError(error), "error");
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
});

// Login: authenticate with Firebase and load the user's Firestore profile.
const loginForm = document.querySelector("#loginForm");
const googleLoginButton = document.querySelector("#googleLogin");
loginForm?.addEventListener("submit", async event => {
  event.preventDefault();

  const formData = new FormData(loginForm);
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");

  if (!email || !password) {
    toast("Enter your email and password.", "error");
    return;
  }

  const submitButton = loginForm.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    requireFirebase();

    const credential = await signInWithEmailAndPassword(auth, email, password);
    await completeLogin(credential.user, email);
  } catch (error) {
    toast(showFirebaseError(error), "error");
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
});

googleLoginButton?.addEventListener("click", async () => {
  googleLoginButton.disabled = true;
  try {
    requireFirebase();
    const result = await signInWithPopup(auth, new GoogleAuthProvider());
    await completeLogin(result.user, result.user.email || "");
  } catch (error) {
    toast(showFirebaseError(error), "error");
  } finally {
    googleLoginButton.disabled = false;
  }
});

const googleRegisterButton = document.querySelector("#googleRegister");
googleRegisterButton?.addEventListener("click", async () => {
  const terms = registerForm.querySelector('input[type="checkbox"][required]');
  if (!terms.checked) {
    terms.reportValidity();
    return;
  }
  const role = String(new FormData(registerForm).get("role") || "Customer");
  if (!["Customer", "Service Provider"].includes(role)) {
    toast("Invalid account role.", "error");
    return;
  }

  googleRegisterButton.disabled = true;
  try {
    requireFirebase();
    const existingGoogleUser = auth.currentUser?.providerData.some(item => item.providerId === "google.com")
      ? auth.currentUser
      : null;
    const user = existingGoogleUser || (await signInWithPopup(auth, new GoogleAuthProvider())).user;
    const email = String(user.email || "").trim().toLowerCase();
    const name = String(user.displayName || email.split("@")[0] || "").trim();
    if (!email || !name) throw new Error("Google did not provide an email and name for this account.");

    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (profileSnapshot.exists()) {
      await completeLogin(user, email);
      return;
    }

    await saveUserProfile(user, name, email, role);
    setSession({
      uid: user.uid,
      name,
      email,
      role,
      ...(role === "Service Provider" ? { approvalStatus: "pending" } : {})
    });
    toast(role === "Service Provider"
      ? "Your registration is waiting for admin approval."
      : "Account created and saved successfully.", "success");
    redirectForRole(role);
  } catch (error) {
    toast(showFirebaseError(error), "error");
  } finally {
    googleRegisterButton.disabled = false;
  }
});

// Password reset
const forgotForm = document.querySelector("#forgotForm");
forgotForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const formData = new FormData(forgotForm);
  const email = String(formData.get("email") || "").trim().toLowerCase();

  if (!email) {
    toast("Enter your email address.", "error");
    return;
  }

  try {
    requireFirebase();
    await sendPasswordResetEmail(auth, email);
    toast("Password reset email sent. Check your inbox.", "success");
  } catch (error) {
    toast(showFirebaseError(error), "error");
  }
});
