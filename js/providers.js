import { getSession } from "./app.js";
import { auth, db } from "./firebase-config.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  Timestamp,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  orderBy,
  where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

function requireDb() {
  if (!db) throw new Error("Firebase is not initialized. Check js/firebase-config.js.");
}

function validExperience(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const years = Number(value);
  return Number.isFinite(years) && years >= 0 && years <= 80 ? years : null;
}

function firstValidExperience(...values) {
  for (const value of values) {
    const years = validExperience(value);
    if (years !== null) return years;
  }
  return null;
}

function normalizeProvider(snapshot) {
  const data = snapshot.data();
  return {
    ...data,
    id: snapshot.id,
    uid: snapshot.id,
    business: data.business || data.name || "",
    category: data.category || data.service || "",
    rating: Number(data.rating || 0),
    experience: firstValidExperience(
      data.experience,
      data.businessDetails?.yearsExperience,
      data.skillVerification?.experience?.years
    ),
    practicalExperienceYears: validExperience(data.practicalExperienceYears),
    price: Number(data.price || 0),
    location: data.location || "",
    skills: data.skills || "",
    description: data.description || "",
    image: data.image || "",
    availability: Array.isArray(data.availability) ? data.availability : [],
    availabilityHolidays: Array.isArray(data.availabilityHolidays) ? data.availabilityHolidays : [],
    portfolioProjects: Array.isArray(data.portfolioProjects) ? data.portfolioProjects : [],
    customerReferences: Array.isArray(data.customerReferences) ? data.customerReferences : []
  };
}

function normalizePublicProvider(snapshot) {
  const provider = normalizeProvider(snapshot);
  return {
    id: provider.id,
    uid: provider.uid,
    name: provider.name || "",
    business: provider.business,
    category: provider.category,
    skills: provider.skills,
    experience: provider.experience,
    practicalExperienceYears: provider.practicalExperienceYears,
    price: provider.price,
    rating: provider.rating,
    location: provider.location,
    city: provider.city || "",
    address: provider.address || "",
    description: provider.description,
    previousWorkDescription: provider.previousWorkDescription || "",
    portfolioProjects: provider.portfolioProjects,
    customerReferences: provider.customerReferences,
    image: provider.image,
    availability: provider.availability,
    availabilityHolidays: provider.availabilityHolidays
  };
}

export async function listApprovedProviders() {
  requireDb();
  const approvedQuery = query(
    collection(db, "providers"),
    where("approvalStatus", "==", "approved"),
    where("verificationStatus", "==", "verified")
  );
  const result = await getDocs(approvedQuery);
  return result.docs.map(normalizePublicProvider);
}

export async function listFeaturedProviders() {
  requireDb();
  const [listings, providers] = await Promise.all([
    getDocs(query(
      collection(db, "featuredListings"),
      where("status", "==", "ACTIVE"),
      where("expiresAt", ">", Timestamp.now()),
      orderBy("expiresAt", "asc"),
      limit(100)
    )),
    listApprovedProviders()
  ]);
  const providersById = new Map(providers.map(provider => [provider.uid, provider]));
  const now = Date.now();
  return listings.docs.flatMap(snapshot => {
    const listing = snapshot.data();
    const provider = providersById.get(listing.providerId);
    if (!provider || listing.expiresAt?.toMillis?.() <= now) return [];
    return [{
      ...provider,
      featuredPackageName: String(listing.packageName || ""),
      featuredPrice: Number(listing.amount || 0),
      featuredExpiresAt: listing.expiresAt
    }];
  });
}

export function providerImageUrl(provider) {
  const image = provider?.image || "";
  if (/^https?:\/\//i.test(image)) return image;
  if (/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]*={0,2}$/.test(image)) return image;
  return "";
}

export async function getApprovedProvider(uid) {
  if (!uid) return null;
  requireDb();
  const result = await getDoc(doc(db, "providers", uid));
  if (!result.exists()
    || result.data().approvalStatus !== "approved"
    || result.data().verificationStatus !== "verified") return null;
  return normalizePublicProvider(result);
}

export async function getProvider(uid) {
  requireDb();
  const result = await getDoc(doc(db, "providers", uid));
  return result.exists() ? normalizeProvider(result) : null;
}

export async function listProvidersForAdmin() {
  requireDb();
  const result = await getDocs(collection(db, "providers"));
  return result.docs.map(normalizeProvider);
}

export async function setProviderApproval(uid, approvalStatus) {
  if (!["pending", "approved", "rejected"].includes(approvalStatus)) {
    throw new Error("Invalid provider approval status.");
  }
  let remarks = "";
  if (approvalStatus === "rejected") {
    remarks = window.prompt("Explain why this provider application is being rejected:") || "";
    if (remarks.trim().length < 5) throw new Error("A rejection explanation of at least five characters is required.");
  }
  await reviewProviderApplication(uid, approvalStatus === "pending" ? "under_review" : approvalStatus, remarks);
}

export async function updateOwnProvider(uid, fields) {
  requireDb();
  if (!auth?.currentUser || auth.currentUser.uid !== uid) {
    throw new Error("Sign in again before changing this provider profile.");
  }
  const permitted = [
    "name", "business", "service", "category", "skills", "experience",
    "location", "description", "image", "phone", "price", "availability",
    "availabilityHolidays", "address", "city"
  ];
  const updates = Object.fromEntries(
    Object.entries(fields).filter(([key]) => permitted.includes(key))
  );
  await updateDoc(doc(db, "providers", uid), updates);
}

export async function addProviderAvailability(uid, availability) {
  const slot = validateAvailability(availability);
  await mutateProviderArray(uid, "availability", current => {
    if (current.some(item => isSameSlot(item, slot))) {
      throw new Error("A time slot already exists for that weekday and start time.");
    }
    return [...current, slot];
  });
}

export async function updateProviderAvailability(uid, index, availability) {
  const slot = validateAvailability(availability);
  await mutateProviderArray(uid, "availability", current => {
    if (!Number.isInteger(index) || index < 0 || index >= current.length) {
      throw new Error("The time slot could not be found. Refresh and try again.");
    }
    if (current.some((item, itemIndex) => itemIndex !== index && isSameSlot(item, slot))) {
      throw new Error("A time slot already exists for that weekday and start time.");
    }
    return current.map((item, itemIndex) => itemIndex === index ? slot : item);
  });
}

export async function markProviderHoliday(uid, day) {
  validateWeekday(day);
  await mutateProviderArray(uid, "availabilityHolidays", current => {
    if (current.includes(day)) throw new Error(`${day} is already marked as a holiday.`);
    return [...current, day];
  });
}

export async function updateProviderHoliday(uid, oldDay, newDay) {
  validateWeekday(oldDay);
  validateWeekday(newDay);
  await mutateProviderArray(uid, "availabilityHolidays", current => {
    const index = current.indexOf(oldDay);
    if (index < 0) throw new Error("The holiday could not be found. Refresh and try again.");
    if (newDay !== oldDay && current.includes(newDay)) {
      throw new Error(`${newDay} is already marked as a holiday.`);
    }
    return [...current.filter(day => day !== oldDay), newDay];
  });
}

export async function removeProviderHoliday(uid, day) {
  validateWeekday(day);
  await mutateProviderArray(uid, "availabilityHolidays", current => {
    if (!current.includes(day)) throw new Error("The holiday could not be found. Refresh and try again.");
    return current.filter(item => item !== day);
  });
}

const providerWeekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function validateWeekday(day) {
  if (!providerWeekdays.includes(day)) throw new Error("Choose a valid weekday.");
}

function validateAvailability(availability) {
  const day = String(availability?.day || "").trim();
  const start = String(availability?.start || "").trim().toUpperCase();
  const end = String(availability?.end || "").trim().toUpperCase();
  const slot = String(availability?.slot || "").trim();
  validateWeekday(day);
  if (!/^(0[1-9]|1[0-2]):[0-5]\d (AM|PM)$/.test(start)
    || !/^(0[1-9]|1[0-2]):[0-5]\d (AM|PM)$/.test(end)
    || timeInMinutes(end) <= timeInMinutes(start)
    || !slot || slot.length > 120) {
    throw new Error("Choose a valid start and end time and time slot label. The end time must be later than the start time.");
  }
  return { day, start, end, slot };
}

function timeInMinutes(value) {
  const [, hour, minute, period] = value.match(/^(0[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/);
  return ((Number(hour) % 12) + (period === "PM" ? 12 : 0)) * 60 + Number(minute);
}

function isSameSlot(existing, slot) {
  return existing && typeof existing === "object"
    && existing.day === slot.day && String(existing.start || "").toUpperCase() === slot.start;
}

async function mutateProviderArray(uid, field, mutate) {
  if (!auth) throw new Error("Firebase Authentication is not initialized.");
  await auth.authStateReady();
  currentUserFor(uid);
  const providerRef = doc(db, "providers", uid);
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(providerRef);
    if (!snapshot.exists()) throw new Error("Provider profile could not be found.");
    const values = snapshot.data()[field];
    const current = Array.isArray(values) ? values : [];
    transaction.update(providerRef, { [field]: mutate(current) });
  });
}

function currentUserFor(uid) {
  requireDb();
  if (!auth?.currentUser || auth.currentUser.uid !== uid) {
    throw new Error("Sign in again before submitting your application.");
  }
  return auth.currentUser;
}

function getFirestoreWriteError(error, operation) {
  if (error.code === "permission-denied") {
    return new Error(`Firestore denied ${operation}. Confirm that you are signed in with the correct account and that the deployed Firestore rules allow this action.`);
  }
  if (error.code === "unavailable" || error.code === "deadline-exceeded") {
    return new Error(`Could not ${operation} because Firestore is temporarily unreachable. Check your connection and try again.`);
  }
  if (error.code === "resource-exhausted") {
    return new Error(`Could not ${operation} because the submitted information is too large.`);
  }
  return new Error(error.message || `Could not ${operation}. Please try again.`);
}

function isAdminRole(role) {
  return typeof role === "string" && /^\s*(admin|administrator)\s*$/i.test(role);
}

function validEmbeddedUpload(file) {
  const prefixes = {
    "image/jpeg": "data:image/jpeg;base64,",
    "image/png": "data:image/png;base64,",
    "application/pdf": "data:application/pdf;base64,"
  };
  const prefix = prefixes[file?.contentType];
  if (!prefix || typeof file.originalName !== "string"
    || file.originalName.length < 1 || file.originalName.length > 255
    || !Number.isInteger(file.size) || file.size < 1 || file.size > 450 * 1024
    || typeof file.dataUrl !== "string" || !file.dataUrl.startsWith(prefix)) return false;
  const encoded = file.dataUrl.slice(prefix.length);
  return file.dataUrl.length <= 615000 && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded);
}

export async function submitProviderApplication(uid, application) {
  const user = currentUserFor(uid);
  const reference = doc(db, "verificationRequests", uid);
  let existing;
  try {
    existing = await getDoc(reference);
  } catch (error) {
    console.error("Could not check for an existing provider verification request:", error);
    throw getFirestoreWriteError(error, "check for an existing verification request");
  }
  const existingData = existing.exists() ? existing.data() : null;
  const status = existingData?.verificationStatus || "pending";
  if (existingData && !["rejected", "resubmission_required"].includes(status)) {
    throw new Error("A verification request has already been submitted for this account.");
  }
  const reviewFields = existingData ? {
    ...(existingData.adminRemarks !== undefined ? { adminRemarks: existingData.adminRemarks } : {}),
    ...(existingData.reviewedAt !== undefined ? { reviewedAt: existingData.reviewedAt } : {}),
    ...(existingData.reviewedBy !== undefined ? { reviewedBy: existingData.reviewedBy } : {})
  } : {};
  const submitted = {
    ...application,
    ...reviewFields,
    userId: user.uid,
    verificationType: "provider",
    verificationStatus: status,
    submittedAt: serverTimestamp()
  };

  try {
    await setDoc(doc(db, "verificationRequests", user.uid), submitted);
  } catch (error) {
    console.error("Could not save provider verification request to Firestore:", error);
    throw getFirestoreWriteError(error, "save your verification request");
  }
  return status;
}

export async function reviewProviderApplication(uid, status, remarks = "") {
  requireDb();
  const user = auth?.currentUser;
  if (!user) throw new Error("Sign in again before reviewing an application.");
  if (!["approved", "rejected", "under_review", "resubmission_required"].includes(status)) {
    throw new Error("Invalid verification review status.");
  }
  const normalizedRemarks = String(remarks).trim().slice(0, 1200);
  if (["rejected", "resubmission_required"].includes(status) && normalizedRemarks.length < 5) {
    throw new Error("Provide an explanation of at least five characters.");
  }
  if (user.uid === uid) throw new Error("Administrators cannot review their own verification request.");
  const session = getSession();
  if (session?.uid && session.uid !== user.uid) {
    throw new Error("Your signed-in account changed. Refresh the page and sign in again before reviewing.");
  }
  let operatorProfile;
  try {
    operatorProfile = await getDoc(doc(db, "users", user.uid));
  } catch (error) {
    console.error("Could not verify the administrator profile for a provider review.", {
      adminUid: user.uid,
      errorCode: error.code || "unknown"
    }, error);
    throw getFirestoreWriteError(error, "verify administrator access");
  }
  if (!operatorProfile.exists() || !isAdminRole(operatorProfile.data().role)) {
    throw new Error("The signed-in account is not an administrator in Firestore. Check users/{uid}.role and sign in again.");
  }

  const applicationReference = doc(db, "verificationRequests", uid);
  const providerReference = doc(db, "providers", uid);
  const reviewReference = doc(collection(db, "verificationReviews", uid, "history"));
  const reviewContext = {
    adminUid: user.uid,
    providerUid: uid,
    requestedStatus: status
  };
  let failedOperation = "start review transaction";
  let stagedWrites = [];

  try {
    await runTransaction(db, async transaction => {
      stagedWrites = [];
      failedOperation = "read verification request and provider profile";
      const [applicationSnapshot, providerSnapshot] = await Promise.all([
        transaction.get(applicationReference),
        transaction.get(providerReference)
      ]);
      failedOperation = "validate verification request and provider profile";
      if (!applicationSnapshot.exists() || !providerSnapshot.exists()) {
        throw new Error("The provider application could not be found.");
      }

      const application = applicationSnapshot.data();
      const skill = application.skillVerification || {};
      const personal = application.personalDetails || {};
      const business = application.businessDetails || {};
      const attachments = application.attachments || {};
      const methods = Array.isArray(skill.methods) ? skill.methods : [];
      const existingProvider = providerSnapshot.data();
      const businessExperience = validExperience(business.yearsExperience);
      const practicalExperience = validExperience(skill.experience?.years);
      const publishedExperience = firstValidExperience(
        businessExperience,
        practicalExperience,
        existingProvider.experience
      );
      const legacyServices = Array.isArray(business.services)
        ? business.services.filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean).slice(0, 40)
        : [];
      const portfolioProjects = methods.includes("portfolio") && Array.isArray(skill.portfolio)
        ? skill.portfolio.filter(item => item && typeof item.title === "string" && typeof item.description === "string")
          .slice(0, 20)
          .map(item => ({
            title: item.title.trim().slice(0, 160),
            description: item.description.trim().slice(0, 1200),
            link: typeof item.link === "string" && /^https?:\/\//i.test(item.link.trim())
              ? item.link.trim().slice(0, 2048)
              : ""
          }))
        : [];
      const customerReferences = methods.includes("experience")
        && skill.experience?.referencesPublic === true
        && Array.isArray(skill.experience.references)
        ? skill.experience.references.filter(value => typeof value === "string")
          .map(value => value.trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 10)
        : [];
      const certificates = Array.isArray(attachments.certificates) ? attachments.certificates : [];
      const experiencePhotos = Array.isArray(attachments.experiencePhotos) ? attachments.experiencePhotos : [];
      const portfolioFiles = Array.isArray(attachments.portfolio) ? attachments.portfolio : [];
      const workPhotos = Array.isArray(skill.experience?.workPhotos) ? skill.experience.workPhotos : [];
      const hasCertificateEvidence = methods.includes("certificate")
        && Array.isArray(skill.certificates) && skill.certificates.length > 0
        && skill.certificates.every(item => item
          && typeof item.title === "string" && item.title.trim().length > 0)
        && certificates.length === skill.certificates.length
        && certificates.every(validEmbeddedUpload);
      const hasExperienceEvidence = methods.includes("experience")
        && typeof skill.experience?.previousWorkDescription === "string"
        && skill.experience.previousWorkDescription.trim().length > 0
        && Number.isFinite(Number(skill.experience?.years))
        && Number(skill.experience.years) >= 0
        && Number(skill.experience.years) <= 80
        && experiencePhotos.length === workPhotos.length
        && experiencePhotos.every(validEmbeddedUpload);
      const hasPortfolioEvidence = methods.includes("portfolio")
        && Array.isArray(skill.portfolio) && skill.portfolio.length > 0
        && skill.portfolio.every(item => item
          && typeof item.title === "string" && item.title.trim().length > 0
          && typeof item.description === "string" && item.description.trim().length > 0)
        && portfolioFiles.length === skill.portfolio.length
        && portfolioFiles.every(validEmbeddedUpload);
      failedOperation = "validate approval evidence";
      if (status === "approved"
        && (!validEmbeddedUpload(attachments.identityDocument)
          || !methods.length
          || (methods.includes("certificate") && !hasCertificateEvidence)
          || (methods.includes("experience") && !hasExperienceEvidence)
          || (methods.includes("portfolio") && !hasPortfolioEvidence))) {
        throw new Error("Cannot approve an application without a valid identity document and complete files for each selected verification method.");
      }

      const verificationStatus = status === "approved" ? "verified" : status;
      failedOperation = "update verification request";
      transaction.update(applicationReference, {
        verificationStatus,
        adminRemarks: normalizedRemarks,
        reviewedAt: serverTimestamp(),
        reviewedBy: user.uid
      });
      stagedWrites.push("verificationRequests/" + uid);
      failedOperation = "update provider profile";
      transaction.update(providerReference, {
        approvalStatus: status === "approved" ? "approved" : "pending",
        verificationStatus,
        ...(status === "approved" ? {
          name: typeof personal.fullName === "string" && personal.fullName.trim()
            ? personal.fullName.trim().slice(0, 120)
            : existingProvider.name || "",
          business: typeof business.businessName === "string" && business.businessName.trim()
            ? business.businessName.trim().slice(0, 120)
            : "Independent provider",
          category: typeof business.category === "string" ? business.category.trim().slice(0, 100) : "",
          skills: typeof business.skills === "string" && business.skills.trim()
            ? business.skills.trim().slice(0, 1200)
            : legacyServices.join(", ").slice(0, 1200) || existingProvider.skills || "",
          description: typeof business.description === "string" ? business.description.trim().slice(0, 1200) : "",
          address: typeof business.address === "string" ? business.address.trim().slice(0, 300) : "",
          city: typeof business.city === "string" ? business.city.trim().slice(0, 100) : "",
          location: typeof business.city === "string" ? business.city.trim().slice(0, 100) : "",
          experience: publishedExperience,
          practicalExperienceYears: practicalExperience,
          previousWorkDescription: methods.includes("experience")
            && typeof skill.experience?.previousWorkDescription === "string"
            ? skill.experience.previousWorkDescription.trim().slice(0, 1200)
            : "",
          customerReferences,
          portfolioProjects,
          ...(validEmbeddedUpload(attachments.profilePicture)
            ? { image: attachments.profilePicture.dataUrl }
            : {})
        } : {})
      });
      stagedWrites.push("providers/" + uid);
      failedOperation = "write verification review history";
      transaction.set(reviewReference, {
        adminUid: user.uid,
        status,
        remarks: normalizedRemarks,
        reviewedAt: serverTimestamp()
      });
      stagedWrites.push("verificationReviews/" + uid + "/history/" + reviewReference.id);
      failedOperation = "commit review transaction; inspect staged write paths";
    });
  } catch (error) {
    console.error("Provider verification review operation failed.", {
      ...reviewContext,
      failedOperation,
      stagedWrites,
      errorCode: error.code || "unknown",
      errorMessage: error.message || "No error message supplied."
    }, error);
    if (error.message === "The provider application could not be found."
      || error.message.startsWith("Cannot approve an application")) throw error;
    throw getFirestoreWriteError(error, "save the verification review");
  }
}

export async function listVerificationRequests() {
  requireDb();
  const result = await getDocs(collection(db, "verificationRequests"));
  return result.docs.map(snapshot => ({ ...snapshot.data(), providerUid: snapshot.id }));
}

export async function getVerificationRequest(uid) {
  requireDb();
  const result = await getDoc(doc(db, "verificationRequests", uid));
  return result.exists() ? result.data() : null;
}
