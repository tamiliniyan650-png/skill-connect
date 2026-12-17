const configuredPaymentApiUrl = "";
const localPaymentApiUrl = ["localhost", "127.0.0.1"].includes(window.location.hostname)
  ? `http://${window.location.hostname}:3001`
  : "";

export const PAYMENT_API_BASE_URL = configuredPaymentApiUrl || localPaymentApiUrl;