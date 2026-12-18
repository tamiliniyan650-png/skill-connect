
const paymentApiUrls = {
  production: "https://skill-connect-api-dg38.onrender.com",
  development: "http://localhost:3001"
};

const isLocalDevelopment = typeof window !== "undefined"
  && ["localhost", "127.0.0.1"].includes(window.location.hostname);

export const PAYMENT_API_BASE_URL = isLocalDevelopment
  ? paymentApiUrls.development
  : paymentApiUrls.production;
