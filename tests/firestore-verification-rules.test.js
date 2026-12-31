import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDocs,
  query,
  getDoc,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  where
} from "firebase/firestore";

const projectId = "demo-skillconnect-review";
const adminRole = "  AdMiNiStRaToR  ";
let testEnvironment;
let fixture;
let fixtureNumber = 0;

const identityDocument = {
  originalName: "identity.pdf",
  contentType: "application/pdf",
  size: 1,
  dataUrl: "data:application/pdf;base64,QQ=="
};

const profilePicture = {
  originalName: "profile.jpg",
  contentType: "image/jpeg",
  size: 1,
  dataUrl: "data:image/jpeg;base64,QQ=="
};

function applicationRecord(providerUid, {
  invalidIdentity = false,
  includeProfilePicture = true
} = {}) {
  return {
    userId: providerUid,
    verificationType: "provider",
    personalDetails: {
      fullName: "Test Provider",
      email: "provider@example.test",
      mobile: "1234567890"
    },
    businessDetails: {
      businessName: "Test Services",
      address: "1 Test Street",
      city: "Test City",
      category: "Cleaning",
      skills: "Deep cleaning, stain removal",
      yearsExperience: 3,
      description: "Professional cleaning services."
    },
    identityVerification: {
      documentType: "Passport",
      expiryDate: ""
    },
    skillVerification: {
      methods: ["experience"],
      certificates: [],
      experience: {
        years: 3,
        previousWorkDescription: "Three years of professional cleaning work.",
        references: [],
        referencesPublic: false,
        workPhotos: []
      },
      portfolio: []
    },
    verificationStatus: "pending",
    attachments: {
      ...(includeProfilePicture ? { profilePicture } : {}),
      identityDocument: invalidIdentity
        ? { ...identityDocument, dataUrl: "not-an-image-or-document" }
        : identityDocument,
      certificates: [],
      experiencePhotos: [],
      portfolio: []
    },
    submittedAt: Timestamp.now()
  };
}

async function seedFixture({ invalidIdentity = false, includeProfilePicture = true } = {}) {
  fixtureNumber += 1;
  const currentFixture = {
    adminUid: `verification-review-admin-${fixtureNumber}`,
    providerUid: `verification-review-provider-${fixtureNumber}`
  };
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", currentFixture.adminUid), {
        uid: currentFixture.adminUid,
        role: adminRole
      }),
      setDoc(doc(db, "users", currentFixture.providerUid), {
        uid: currentFixture.providerUid,
        role: "Service Provider"
      }),
      setDoc(doc(db, "providers", currentFixture.providerUid), {
        uid: currentFixture.providerUid,
        approvalStatus: "pending",
        verificationStatus: "pending"
      }),
      setDoc(
        doc(db, "verificationRequests", currentFixture.providerUid),
        applicationRecord(currentFixture.providerUid, { invalidIdentity, includeProfilePicture })
      )
    ]);
  });
  return currentFixture;
}

async function applyReview(db, { adminUid, providerUid }, status, remarks = "") {
  const applicationRef = doc(db, "verificationRequests", providerUid);
  const providerRef = doc(db, "providers", providerUid);
  const historyRef = doc(db, "verificationReviews", providerUid, "history", `review-${status}`);
  const verificationStatus = status === "approved" ? "verified" : status;

  await runTransaction(db, async transaction => {
    const [application, provider] = await Promise.all([
      transaction.get(applicationRef),
      transaction.get(providerRef)
    ]);
    assert.ok(application.exists());
    assert.ok(provider.exists());
    const providerUpdates = {
      approvalStatus: status === "approved" ? "approved" : "pending",
      verificationStatus
    };
    if (status === "approved") {
      const applicationData = application.data();
      const personal = applicationData.personalDetails;
      const business = applicationData.businessDetails;
      const skill = applicationData.skillVerification;
      providerUpdates.name = personal.fullName;
      providerUpdates.business = business.businessName;
      providerUpdates.category = business.category;
      providerUpdates.skills = business.skills;
      providerUpdates.description = business.description;
      providerUpdates.address = business.address;
      providerUpdates.city = business.city;
      providerUpdates.location = business.city;
      providerUpdates.experience = business.yearsExperience;
      providerUpdates.practicalExperienceYears = skill.experience.years;
      providerUpdates.previousWorkDescription = skill.experience.previousWorkDescription;
      providerUpdates.customerReferences = [];
      providerUpdates.portfolioProjects = [];
      if (applicationData.attachments.profilePicture) {
        providerUpdates.image = applicationData.attachments.profilePicture.dataUrl;
      }
    }
    transaction.update(applicationRef, {
      verificationStatus,
      adminRemarks: remarks,
      reviewedAt: serverTimestamp(),
      reviewedBy: adminUid
    });
    transaction.update(providerRef, providerUpdates);
    transaction.set(historyRef, {
      adminUid,
      status,
      remarks,
      reviewedAt: serverTimestamp()
    });
  });
}

before(async () => {
  testEnvironment = await initializeTestEnvironment({ projectId });
});

beforeEach(async () => {
  fixture = await seedFixture();
});

after(async () => {
  await testEnvironment?.cleanup();
});

const reviewActions = [
  ["under review", "under_review", ""],
  ["approval", "approved", ""],
  ["rejection", "rejected", "Application does not meet requirements."],
  ["resubmission request", "resubmission_required", "Please update the submitted evidence."]
];

for (const [label, status, remarks] of reviewActions) {
  test(`admin can save a provider verification ${label} atomically`, async () => {
    const db = testEnvironment.authenticatedContext(fixture.adminUid).firestore();
    await assertSucceeds(applyReview(db, fixture, status, remarks));

    const [application, provider, history] = await Promise.all([
      getDoc(doc(db, "verificationRequests", fixture.providerUid)),
      getDoc(doc(db, "providers", fixture.providerUid)),
      getDoc(doc(db, "verificationReviews", fixture.providerUid, "history", `review-${status}`))
    ]);
    const expectedVerificationStatus = status === "approved" ? "verified" : status;
    assert.equal(application.data().verificationStatus, expectedVerificationStatus);
    assert.equal(application.data().reviewedBy, fixture.adminUid);
    assert.equal(provider.data().approvalStatus, status === "approved" ? "approved" : "pending");
    assert.equal(provider.data().verificationStatus, expectedVerificationStatus);
    if (status === "approved") {
      assert.equal(provider.data().image, profilePicture.dataUrl);
    }
    assert.equal(history.data().adminUid, fixture.adminUid);
    assert.equal(history.data().status, status);
  });
}

test("non-admin cannot perform a provider verification review", async () => {
  const db = testEnvironment.authenticatedContext("unprivileged-user").firestore();
  await assertFails(applyReview(db, fixture, "under_review"));
});

test("customers can query only active, approved and verified providers", async () => {
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "providers", "active-approved-provider"), {
        approvalStatus: "approved",
        verificationStatus: "verified",
        active: true
      }),
      setDoc(doc(db, "providers", "inactive-approved-provider"), {
        approvalStatus: "approved",
        verificationStatus: "verified",
        active: false
      })
    ]);
  });

  const db = testEnvironment.authenticatedContext("customer").firestore();
  const result = await getDocs(query(
    collection(db, "providers"),
    where("approvalStatus", "==", "approved"),
    where("verificationStatus", "==", "verified"),
    where("active", "==", true)
  ));
  assert.deepEqual(result.docs.map(provider => provider.id), ["active-approved-provider"]);
});

test("admin role on a different UID does not grant reviewer access", async () => {
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "users", "different-admin-uid"), {
      uid: "different-admin-uid",
      role: "admin"
    });
  });
  const db = testEnvironment.authenticatedContext("unprivileged-user").firestore();
  await assertFails(applyReview(db, fixture, "under_review"));
});

test("user profile with a null role cannot review applications", async () => {
  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "users", "unprivileged-user"), {
      uid: "unprivileged-user",
      role: null
    });
  });
  const db = testEnvironment.authenticatedContext("unprivileged-user").firestore();
  await assertFails(applyReview(db, fixture, "under_review"));
});

test("provider cannot be approved without a verified review in the same transaction", async () => {
  const db = testEnvironment.authenticatedContext(fixture.adminUid).firestore();
  const providerRef = doc(db, "providers", fixture.providerUid);
  await assertFails(runTransaction(db, async transaction => {
    const provider = await transaction.get(providerRef);
    assert.ok(provider.exists());
    transaction.update(providerRef, {
      approvalStatus: "approved",
      verificationStatus: "verified"
    });
  }));
});

test("verification cannot be marked verified without provider approval in the same transaction", async () => {
  const db = testEnvironment.authenticatedContext(fixture.adminUid).firestore();
  const applicationRef = doc(db, "verificationRequests", fixture.providerUid);
  await assertFails(runTransaction(db, async transaction => {
    const application = await transaction.get(applicationRef);
    assert.ok(application.exists());
    transaction.update(applicationRef, {
      verificationStatus: "verified",
      adminRemarks: "",
      reviewedAt: serverTimestamp(),
      reviewedBy: fixture.adminUid
    });
  }));
});

test("admin can approve an application without an optional profile picture", async () => {
  fixture = await seedFixture({ includeProfilePicture: false });
  const db = testEnvironment.authenticatedContext(fixture.adminUid).firestore();
  await assertSucceeds(applyReview(db, fixture, "approved"));
  const provider = await getDoc(doc(db, "providers", fixture.providerUid));
  assert.equal(provider.data().approvalStatus, "approved");
  assert.equal("image" in provider.data(), false);
});

test("approval is denied when the application fails getAfter verification checks", async () => {
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(
      doc(db, "verificationRequests", fixture.providerUid),
      applicationRecord(fixture.providerUid, { invalidIdentity: true })
    );
  });
  const db = testEnvironment.authenticatedContext(fixture.adminUid).firestore();
  await assertFails(applyReview(db, fixture, "approved"));

  await testEnvironment.withSecurityRulesDisabled(async context => {
    const adminDb = context.firestore();
    const [application, provider, history] = await Promise.all([
      getDoc(doc(adminDb, "verificationRequests", fixture.providerUid)),
      getDoc(doc(adminDb, "providers", fixture.providerUid)),
      getDoc(doc(adminDb, "verificationReviews", fixture.providerUid, "history", "review-approved"))
    ]);
    assert.equal(application.data().verificationStatus, "pending");
    assert.equal(provider.data().approvalStatus, "pending");
    assert.equal(history.exists(), false);
  });
});
