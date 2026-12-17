export function errorText(error) {
  const providerError = error?.error && typeof error.error === "object"
    ? error.error
    : error?.response?.data?.error;
  const text = value => typeof value === "string"
    ? value.replace(/[\r\n]+/g, " ").slice(0, 300)
    : "";
  const statusCode = Number.isInteger(error?.statusCode)
    ? error.statusCode
    : error?.response?.status;
  return [
    Number.isInteger(statusCode) ? `HTTP ${statusCode}` : "",
    text(providerError?.code),
    text(providerError?.description),
    text(providerError?.reason),
    text(error?.message)
  ].filter(Boolean).join(": ") || "Unspecified payment provider error";
}

export function razorpayOrderFailure(error) {
  const statusCode = Number.isInteger(error?.statusCode)
    ? error.statusCode
    : error?.response?.status;
  if (statusCode === 401) {
    return {
      code: "failed-precondition",
      message: "Razorpay rejected the configured credentials. Use a matching active test-mode Key ID and Key Secret, then restart the payment API."
    };
  }
  return { code: "unavailable", message: "Razorpay could not create a payment order. Please try again." };
}
