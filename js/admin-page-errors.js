(() => {
  function showError(message) {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => showError(message), { once: true });
      return;
    }

    let status = document.querySelector("[role='status']");
    if (!status) {
      status = document.createElement("p");
      document.body.prepend(status);
    }

    status.setAttribute("role", "alert");
    status.textContent = message;
    status.style.cssText = "margin:16px;padding:14px;border:1px solid #f3b4b4;border-radius:8px;background:#fff1f1;color:#b42318";
  }

  window.addEventListener("error", event => {
    const message = event.target !== window
      ? "An admin page script failed to load. Check your connection and reload the page."
      : `An admin page script error occurred: ${event.message || "unknown error"}`;
    showError(message);
  }, true);

  window.addEventListener("unhandledrejection", event => {
    const reason = event.reason;
    showError(`An admin page operation failed: ${reason?.message || String(reason || "unknown error")}`);
  });
})();
