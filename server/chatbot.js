const adminKnowledge = [
  {
    id: "admin-verification",
    title: "Review provider verification",
    aliases: ["approve a provider", "monitor provider verification", "review verification application", "approve verify provider documents", "நிர்வாகி provider approve"],
    answer: "Open Admin Dashboard → Verification (admin/verification.html). Search or filter applications by category/status, review the submitted application, then approve, reject with an explanation, or request resubmission. Review history is recorded. You cannot approve your own provider application.",
    answerTamil: "Admin Dashboard → Verification (admin/verification.html) திறக்கவும். Category/status மூலம் application தேடி விவரங்களைப் பார்த்து approve, விளக்கத்துடன் reject அல்லது மீண்டும் சமர்ப்பிக்கக் கோரவும். Review history பதிவு செய்யப்படும். உங்கள் சொந்த provider application-ஐ approve செய்ய முடியாது."
  },
  {
    id: "admin-categories",
    title: "Manage professional categories",
    aliases: ["manage categories", "add service category", "edit categories commission", "category settings", "வகைகளை நிர்வகிக்க"],
    answer: "Open Admin Dashboard → Categories (admin/categories.html). Add/edit a professional category, update its description, commission percentage and optional verification guidance, or mark it inactive. Active categories appear in provider/customer discovery; the legacy services listing workflow is retired.",
    answerTamil: "Admin Dashboard → Categories (admin/categories.html) திறக்கவும். Category சேர்க்க/திருத்த, விளக்கம், commission சதவீதம், விருப்ப verification guidance அமைக்க அல்லது inactive செய்யலாம். Active categories தேடலில் வரும்; பழைய services listing workflow நிறுத்தப்பட்டுள்ளது."
  },
  {
    id: "admin-bookings",
    title: "Manage bookings",
    aliases: ["manage bookings", "booking management admin", "review booking status", "நிர்வாகி booking"],
    answer: "Open Admin Dashboard → Bookings (admin/bookings.html) to review booking details, filter requests and manage permitted status changes. Customer/provider booking pages also update from the live Firestore record.",
    answerTamil: "Admin Dashboard → Bookings (admin/bookings.html)-ல் booking விவரங்களைப் பார்த்து, கோரிக்கைகளை filter செய்து அனுமதிக்கப்பட்ட status மாற்றங்களைச் செய்யலாம். Customer/provider பக்கங்களும் Firestore live பதிவிலிருந்து புதுப்பிக்கப்படும்."
  },
  {
    id: "admin-transactions",
    title: "View transactions and refunds",
    aliases: ["view transactions", "refund online payment", "transaction ledger admin", "payment refund admin", "நிர்வாகி பரிவர்த்தனை"],
    answer: "Open Admin Dashboard → Transactions (admin/transactions.html) for the transaction ledger and available payment/refund actions. Full Razorpay refunds are initiated there; recorded status depends on Razorpay's response and signed webhooks. Never share payment secrets or customer payment details in chat.",
    answerTamil: "Admin Dashboard → Transactions (admin/transactions.html)-ல் transaction ledger மற்றும் கிடைக்கும் payment/refund செயல்களைப் பார்க்கவும். Razorpay refund அங்கிருந்து தொடங்கப்படும்; நிலை Razorpay பதில் மற்றும் கையொப்பமிட்ட webhook-ஐப் பொறுத்தது. Payment secret அல்லது வாடிக்கையாளர் payment விவரங்களை chat-ல் பகிர வேண்டாம்."
  },
  {
    id: "admin-commissions",
    title: "Monitor commissions",
    aliases: ["manage commissions", "commission ledger", "provider earnings commission", "கமிஷன் நிர்வகிக்க"],
    answer: "Open Admin Dashboard → Commissions (admin/commissions.html) to review payment-verified commission and provider-earnings records. Commission is calculated for verified payments; cash collection is handled separately.",
    answerTamil: "Admin Dashboard → Commissions (admin/commissions.html)-ல் payment உறுதிசெய்யப்பட்ட commission மற்றும் provider earnings பதிவுகளைப் பார்க்கவும். உறுதிசெய்யப்பட்ட payment-க்கு commission கணக்கிடப்படும்; cash collection தனியாக கையாளப்படும்."
  },
  {
    id: "admin-payouts",
    title: "Process provider payouts",
    aliases: ["process provider payouts", "manage provider withdrawal", "manage payouts", "view payouts", "payout transaction reference", "நிர்வாகி payout"],
    answer: "Open Admin Dashboard → Payouts (admin/payouts.html). Review payable balances and payout requests, then record the actual external transfer with its amount, method, unique transaction reference and date. SkillConnect records payouts; it does not transfer funds automatically.",
    answerTamil: "Admin Dashboard → Payouts (admin/payouts.html) திறக்கவும். செலுத்தக்கூடிய balance மற்றும் request-ஐ மதிப்பாய்வு செய்து, உண்மையில் வெளியே செய்த transfer-ன் தொகை, முறை, தனித்த transaction reference, தேதி ஆகியவற்றைப் பதிவு செய்யவும். SkillConnect பதிவு செய்கிறது; தானாகப் பணம் அனுப்பாது."
  },
  {
    id: "admin-users",
    title: "Manage users and providers",
    aliases: ["manage users", "manage user accounts", "provider management", "disable user account", "பயனர்களை நிர்வகிக்க"],
    answer: "Use Admin Dashboard → Users (admin/users.html) for user accounts and → Providers (admin/providers.html) for provider records. Administrator roles are assigned outside public registration by changing the user's Firestore profile in Firebase Console; never grant admin by changing browser storage.",
    answerTamil: "பயனர் கணக்குகளுக்கு Admin Dashboard → Users (admin/users.html), provider பதிவுகளுக்கு → Providers (admin/providers.html) பயன்படுத்தவும். Public registration-ல் admin role கிடையாது; Firebase Console-ல் Firestore user profile மாற்றியே வழங்கப்படும். Browser storage மாற்றி admin அனுமதி வழங்க வேண்டாம்."
  },
  {
    id: "admin-complaints",
    title: "Manage complaints",
    aliases: ["manage complaints", "complaint management resolve update", "complaint status admin", "புகார் நிர்வாகம்"],
    answer: "Open Admin Dashboard → Complaints (admin/complaints.html) to review customer complaints, update their status and add the available resolution notes.",
    answerTamil: "Admin Dashboard → Complaints (admin/complaints.html)-ல் வாடிக்கையாளர் புகார்களைப் பார்த்து, நிலையை மாற்றி கிடைக்கும் resolution குறிப்புகளைச் சேர்க்கவும்."
  },
  {
    id: "admin-modules",
    title: "Other admin modules",
    aliases: ["subscription plans", "manage subscriptions", "featured listings packages", "manage featured listings", "platform reports", "manage reports", "admin dashboard pages", "நிர்வாக dashboard"],
    answer: "The dashboard sidebar also links to Overview (admin/dashboard.html), Subscriptions (admin/subscriptions.html), Featured Listings (admin/featured-listings.html), and Reports (admin/reports.html). These modules manage platform summaries, provider plans, featured packages/requests and reports respectively.",
    answerTamil: "Dashboard sidebar-ல் Overview (admin/dashboard.html), Subscriptions (admin/subscriptions.html), Featured Listings (admin/featured-listings.html), Reports (admin/reports.html) உள்ளன. இவை platform summary, provider plans, featured packages/requests மற்றும் reports-ஐ நிர்வகிக்கின்றன."
  }
];

import { isContextualQuestion, isTamilQuestion, searchIntents } from "../js/chatbot-search.js";

export async function answerAdminQuestion({ db, userId, question, previousIntent = "", ApiError }) {
  if (!userId) throw new ApiError("unauthenticated", "Sign in before requesting administrator instructions.");
  if (typeof question !== "string" || !question.trim() || question.length > 500) {
    throw new ApiError("invalid-argument", "Enter a question of 1 to 500 characters.");
  }

  const profile = await db.doc(`users/${userId}`).get();
  const role = String(profile.data()?.role || "").trim().toLowerCase();
  if (!profile.exists || !["admin", "administrator"].includes(role)) {
    throw new ApiError("permission-denied", "Administrator access is required for this workflow.");
  }

  const match = searchIntents(question, adminKnowledge);
  const contextual = isContextualQuestion(question) && previousIntent
    ? adminKnowledge.find(intent => intent.id === previousIntent)
    : null;
  const intent = contextual && (!match || match.score < 0.75) ? contextual : match?.intent;
  if (!intent) {
    return {
      text: isTamilQuestion(question)
        ? "இந்த நிர்வாக workflow பற்றிய உறுதிப்படுத்தப்பட்ட தகவல் அறிவுத் தொகுப்பில் இல்லை. எந்த Admin Dashboard பக்கம் அல்லது செயல்பாடு என்பதைச் சொல்லி மீண்டும் கேளுங்கள்."
        : "I don't have confirmed instructions for that admin workflow. Tell me the Admin Dashboard page or action you mean.",
      intentId: "",
      matched: false
    };
  }

  const isTamil = isTamilQuestion(question);
  const answer = isTamil ? intent.answerTamil : intent.answer;
  return {
    text: contextual && contextual.id === intent.id && (!match || match.score < 0.75)
      ? `${isTamil ? "இந்த செயல்பாட்டிற்கு:" : `For ${intent.title}:`}\n${answer}`
      : answer,
    intentId: intent.id,
    matched: true
  };
}
