# SkillConnect

SkillConnect is a mobile-responsive, vanilla HTML/CSS/JavaScript marketplace connecting customers with local professionals, with Firebase Authentication and Cloud Firestore support.

## Local UI mode

The interface can be opened locally without Firebase, but provider listings and provider registration require Firebase. No sample providers are seeded or displayed. Open `index.html` through a local web server (module imports require HTTP):

```bash
npx serve . --listen 5000
```

## Firebase setup

1. Create a Firebase project; Firebase Authentication and Firestore remain the only Firebase services required for this setup.
2. Enable Email/Password and Google providers in Firebase Authentication. Add local and production website domains to Authentication's authorized domains.
3. Create a Cloud Firestore database.
4. In `js/firebase-config.js`, replace the placeholder values with your Firebase web app configuration.
5. In Firebase Console, open **Firestore Database → Rules**, paste the contents of `firestore.rules`, and select **Publish**.

## Website assistant

The J.A.R.V.I.S. assistant is loaded by the shared frontend app module across the homepage and portal pages. Public knowledge is maintained in `js/chatbot-knowledge.js`; typo-tolerant matching, Tamil/Tanglish recognition and follow-up context are handled by `js/chatbot.js`. No AI provider or API key is configured or required. Administrator answers are kept out of the public Firebase Hosting bundle and served by the authenticated `POST /api/assistant/ask` endpoint using `server/chatbot.js`; the Node API verifies the Firebase ID token and `users/{uid}.role` before returning an answer. The assistant does not read bookings, conversations, payments, verification files, or other private records. Public local answers continue to work if the API is unavailable; admin answers require the deployed Node API. Session chat history is stored separately per signed-in Firebase UID in `sessionStorage` and can be cleared from the widget.

## Provider approval

Provider accounts are written to `providers/{uid}` using the Firebase Authentication UID as the document ID. Registration creates the document with `approvalStatus: "pending"`; provider profile edits cannot change that field. The four-step provider verification page writes application details and small file uploads directly to Firestore at `verificationRequests/{uid}` through the Firebase Web SDK. Certificate, experience, and portfolio details can be combined; certificates are not universally required. A provider can create one request per UID and can update its details after an administrator rejects it or requests changes, without changing its status.

Public provider listings query Firestore for `approvalStatus == "approved"` and `verificationStatus == "verified"`. An approved badge is shown only when the provider record and verification application both indicate verified. Administrators review application details and can approve, reject, or request resubmission (with an explanation). Review history, including administrator UID, status, date, and remarks, is saved in `verificationReviews/{uid}/history/{reviewId}`. Firestore rules permit authenticated service providers to create only their own request, restrict review actions to administrators, and allow resubmission edits only without changing status; administrators cannot review their own request. Publish the updated `firestore.rules` in Firebase Console → Firestore Database → Rules.

On approval, the admin review transaction copies only public professional fields from the private verification request to `providers/{uid}`. It maps `businessDetails.yearsExperience` to the canonical `experience` value and preserves `skillVerification.experience.years` separately as `practicalExperienceYears`. Customers receive an explicit public-field allowlist; verification requests, identity files, certificates, work attachments, and administrator remarks are never read by customer profile pages. Providers must separately confirm they have permission to publish customer references before those references appear publicly.

### Run Firestore rules tests

Install Java 21 or newer and the project dependencies, then run `npm run test:rules` from the project root. The command starts the Firestore Emulator with the complete root `firestore.rules` file and exercises provider verification, payout destination privacy and server-only payout writes, weekly availability updates, booking payments, quotation access and state transitions, and read-only legacy service records. Tests use demo project IDs and do not access the live Firebase project. To publish rule changes, deploy the complete `firestore.rules` file in Firebase Console → Firestore Database → Rules.

The provider dashboard's **My Project Gallery** stores each project in its own Firestore document at `providerGallery/{providerUid}/projects/{projectId}`. Project photographs are resized and compressed to JPEG in the browser, limited to 200 KiB raw / 280,000 encoded bytes, and the complete serialized project document is preflight-limited to 850 KiB. Providers can add, edit, publish privately or publicly, and delete their own projects. Customers query only public projects of approved providers; identity verification attachments are not copied into the gallery. The implementation uses Firestore and the existing Firebase Web SDK only—no Firebase Storage, Node upload API, or Google Cloud credentials.

## Provider verification data

Verification submissions contain the user's Firebase Authentication UID, personal and business details, professional skills, identity-document type, uploaded profile/identity/skills files, selected verification methods, status, and a Firestore server timestamp. Images are resized and compressed in the browser before saving; identity images and PDFs are preserved unchanged. The actual Base64 data URLs are measured against a configurable combined 650 KiB budget, each stored file is capped at 450 KiB raw / 615,000 encoded bytes, and the complete UTF-8 serialized document (including its fields and metadata) is preflight-limited to 850 KiB, leaving headroom below Firestore's 1 MiB hard document limit. Files that cannot fit remain selected and receive a filename-specific explanation; they are never silently dropped. No file is sent to Firebase Storage or a Node API. Identity numbers are not collected. Administrator decisions and review history are also written directly to Firestore, subject to the Firestore security rules.

Run the frontend locally from the project root with:

```bash
npx serve . --listen 5500
```

The verification workflow requires Firebase Authentication and Firestore rules, not a Node.js API, Firebase Storage, or Google Cloud credentials.

## Secure admin setup

Do not allow public registration to create an administrator. For this project's Firestore role-based access, change the existing account's `users/{Firebase Authentication UID}.role` field to `admin` in the Firebase Console. Login and every admin page load read that document directly; the cached browser role is not used to authorize admin access. The Firestore rules prevent users from changing their own role and allow administrative writes only for a user whose Firestore role is `admin` (the legacy `Administrator` value is also recognized). Firebase Console changes are privileged and bypass client security rules.

The admin portal entry page is `admin/dashboard.html`.

## Firestore-backed admin modules

The former provider/admin service-listing screens and workflows have been removed. Professional categories remain available for provider profiles and customer discovery. The `services` collection is retained as historical data: existing documents remain readable by their owners and administrators, but Firestore rules deny creating, editing, or deleting listing records.

Provider weekly availability is saved on each provider profile in Firestore as weekday, 12-hour start/end times (`HH:MM AM/PM`), and time-slot-label entries. Providers can edit configured slots and record recurring weekday holidays in `availabilityHolidays`; customers are offered only matching, unbooked weekday ranges, and holiday dates are blocked by both the booking form and Firestore rules. New bookings and their slot locks retain the selected start and end times, while legacy 24-hour booking times remain supported and display in 12-hour format. Customer bookings are saved in `bookings` with a related `transactions/{bookingId}` ledger document for Cash on Delivery. An authenticated-only `bookingSlots` lock record (without customer details) prevents two active bookings for the same provider/date/time; it is released when a booking is completed, rejected, or cancelled. Customer and provider booking pages and admin booking management subscribe to Firestore in real time. Existing localStorage-only demo bookings are not copied automatically.

## Quotations

Customers can request a provider visit by choosing a date and time, providing an address, and describing the work. Providers can then create itemized quotations with separate amounts for each work item; the composer automatically calculates and displays the subtotal and grand total. Creating a quotation never creates another booking. Quotations are stored in `quotations` with the related booking, provider, and customer IDs. Customers can accept or reject a sent quotation. Only accepted quotations can select Cash on Delivery or Razorpay; cash is recorded as pending collection, while Razorpay payments are recorded as paid only after the backend verifies the Checkout signature and captured payment. Payment orders and verified payment records are stored server-side in `quotationPaymentOrders` and `quotationPayments`, which clients cannot read or write. Quotation notifications are saved in `notifications`.

## Razorpay payments

Online payments use Razorpay Checkout in INR. The Node.js/Express backend creates Razorpay orders from server-validated booking amounts, verifies Checkout signatures and captured payment status with Razorpay, and atomically records the successful payment and its commission before marking the booking paid. The commission percentage is read from the booking's Firestore category at verification time, calculated to the nearest paise, and stored once in `commissions/COM{bookingId}` with the associated transaction. A verified customer payment marks the commission `EARNED`; only recording an actual external provider settlement marks it `PAID`. Refunds reverse commission and provider earnings proportionally, and a full refund marks the commission `REFUNDED`; refunded or refund-pending balances cannot be paid out. Category changes affect future payments only. Signed `order.paid`, `payment.captured`, and `payment.failed` webhooks at `/api/razorpay/webhook` process booking and quotation payments idempotently; failed attempts remain retryable. The Admin Dashboard and Commission Management page read these persisted records, including payment/date/category summaries and filters. Cash on Delivery remains separate and continues to use the manual cash-collection ledger action. Administrators can issue full Razorpay refunds from the Transactions page; refund status is recorded from Razorpay's response and signed refund webhooks.

The backend is in `server/` and runs as a regular Node.js service; it does not use Firebase Cloud Functions or Firebase Secret Manager. Keep Razorpay credentials in the backend host's environment variables or an uncommitted `server/.env` file. Never put them in frontend code, `js/firebase-config.js`, or a committed file. The backend verifies Firebase ID tokens and uses Firebase Admin SDK credentials to access the existing Auth/Firestore project.

Customer profile photos are uploaded to the authenticated Node API at `/api/customer/profile-image` and stored outside Firestore in the directory configured by `PROFILE_UPLOAD_DIRECTORY` (default: `server/profile-uploads`). The photo endpoint is private to the signed-in customer. On hosts with ephemeral filesystems, mount persistent disk storage and set `PROFILE_UPLOAD_DIRECTORY` to that mount path before deploying; otherwise photos will not survive service replacement. No Firebase Storage is used.

### Test mode setup

1. Deploy the `server/` Node app to a Node-compatible host and note its HTTPS origin. Configure the host to start the service with `npm start` from `server/`.
2. Obtain **Test Mode** Key ID and Key Secret from the Razorpay Dashboard.
3. Copy `server/.env.example` to `server/.env` for local development, or configure these variables directly in the backend host's environment:

   ```bash
   RAZORPAY_MODE=test
   RAZORPAY_KEY_ID=rzp_test_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=...
   FRONTEND_ORIGINS=https://skill-connect-91b26.web.app,https://skill-connect-91b26.firebaseapp.com
   ```

   The backend always allows the Firebase Hosting origins above and local origins on ports 3000, 3001, 5000, and 5500 at `localhost` and `127.0.0.1`. Add any other deployed frontend origin (including its `https://` scheme) to `FRONTEND_ORIGINS`, comma-separated, and restart the backend. Configured origins are added to the defaults; do not use a wildcard. On Render, do not set `PORT` manually: the service listens on Render's provided `PORT`.

   For local credentials, download a service-account JSON from Firebase Console → Project settings → Service accounts. Place it in the backend directory as `server/serviceAccountKey.json` (next to `server/index.js`) and set `FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json` in `server/.env`. The local backend defaults to port `3001`; Render supplies its own `PORT` and `FIREBASE_SERVICE_ACCOUNT_PATH` environment settings, which take precedence over `.env`. On Render, upload the service-account JSON as a secret file and set `FIREBASE_SERVICE_ACCOUNT_PATH=/etc/secrets/service-account.json`.

   The backend service account must belong to the same Firebase project as the admin portal. Payout actions verify the signed-in user's `users/{uid}.role` in the backend's Firestore; if the portal accepts the user as an administrator but the API rejects the action, verify the Render service-account secret and that user's role in the project it belongs to.

   ```dotenv
   FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json
   ```

   Relative paths resolve from `server/`; this path takes precedence if both credential settings are present. The file must contain non-empty service-account JSON with a valid PEM `private_key`; startup aborts with a redacted diagnostic if the file or key is invalid. The filename is ignored by Git. Alternatively, omit the path and set `FIREBASE_SERVICE_ACCOUNT_JSON` to the complete one-line JSON in single quotes, preserving escaped private-key newlines (`\n`) as shown in `server/.env.example`. The regular local Node backend needs neither Firebase Blaze nor Firebase Secret Manager. Keep the downloaded file and `.env` private; never commit credentials.
4. `js/payment-config.js` selects `http://localhost:3001` for local pages served from `localhost` or `127.0.0.1`, and uses `https://skill-connect-api-dg38.onrender.com` for the deployed site. Update these two URLs in that file if either host changes.
5. In one terminal, install and start the backend locally:

   ```bash
   npm --prefix server install
   npm --prefix server start
   ```

6. In a second terminal from the project root, start the frontend:

   ```bash
   npx firebase emulators:start --only hosting
   ```

   Open the Hosting URL printed by Firebase (normally `http://127.0.0.1:5000`). Restart the backend after changing `server/.env`.
7. In Razorpay Dashboard, register `https://<backend-host>/api/razorpay/webhook` and enable `order.paid`, `payment.captured`, `payment.failed`, `refund.processed`, and `refund.failed` events. Use the same webhook secret configured above.
8. Deploy the static customer and admin pages with `firebase deploy --only hosting`.

The backend rejects a key ID whose `rzp_test_` / `rzp_live_` prefix does not match `RAZORPAY_MODE`. When test credentials or the backend URL are missing or incorrectly configured, checkout reports a clear error and no online transaction is created.

Run the backend signature checks with `npm --prefix server test`.

### Live mode

After completing end-to-end testing, replace `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` with the **Live Mode** credentials and set `RAZORPAY_MODE=live` in the backend environment, then restart/redeploy the Node service. Do not mix test and live credentials. Live payments will not work until Razorpay activates the account and the live credentials and webhook are configured.

## Database collections

`users`, `providers`, `verificationRequests`, `verificationReviews`, `providerGallery`, `categories`, `services` (legacy, read-only), `bookings`, `bookingSlots`, `quotations`, `paymentOrders` (server-only), `quotationPaymentOrders` (server-only), `quotationPayments` (server-only), `reviews`, `availability`, `conversations`, `subscriptionPlans`, `subscriptions`, `transactions`, `commissions`, `providerPayoutSettings` (provider-private), `payouts` (server-managed), `providerPayoutLocks` (server-only), `payoutTransactionReferences` (server-only), `featuredListings`, `complaints`, `notifications`, and `adminLogs`.

## Payment and payout notes

- Razorpay Checkout handles card and supported payment details; SkillConnect never receives or stores card data.
- Cash is collected outside Razorpay and marked separately by an administrator.
- Provider withdrawals require an available balance of at least ₹500 and reserve the full available commission-backed earnings balance. Requests can be `REQUESTED`, `APPROVED`, `REJECTED`, `PROCESSING`, or `PAID`; administrators record `PAID` only after a successful external transfer, including its amount, method, transaction reference, payout date, and admin ID. Transaction references are unique. Payouts are administrative ledger records, not bank transfers; no automatic payout gateway is connected.
- Providers can securely maintain one preferred UPI or bank destination in `providerPayoutSettings/{uid}`. It is readable only by that provider; payout requests snapshot the selected destination for administrators. Payout and commission settlement records are written only by the backend.
- The Node API host and Razorpay may have their own usage charges. Firebase Cloud Functions are not used by payment processing.
- Refund authorization checks the administrator's Firestore user role on the server.

## Firebase Hosting

```bash
npm install -g firebase-tools
firebase login
firebase init
firebase use --add
firebase deploy --only hosting
```
