import { auth } from "./firebase-config.js";
import { answerQuestion, searchKnowledge } from "./chatbot.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";

const historyKey = "skillconnect_assistant_history";
const welcomeMessage = "Hello! Welcome to SkillConnect. I'm your AI assistant. How can I help you find the right service today?";

function appendStylesheet() {
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = new URL("../css/chatbot.css", import.meta.url).href;
  document.head.append(stylesheet);
}

function safeHistory(key) {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(key) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter(item => item && ["user", "assistant"].includes(item.role)
        && typeof item.text === "string").slice(-40)
      : [];
  } catch {
    return [];
  }
}

function storeHistory(key, history, previousIntent) {
  try {
    sessionStorage.setItem(key, JSON.stringify(history.slice(-40)));
    sessionStorage.setItem(`${key}_context`, previousIntent);
  } catch (error) {
    console.error("Could not save assistant session history:", error);
  }
}

const adminRouteHints = [
  "approve provider", "monitor provider verification", "review verification application",
  "verification approve", "manage categories", "add category", "edit category",
  "category management", "manage bookings", "booking management", "view transactions",
  "transaction ledger", "refund online payment", "manage commissions", "commission ledger",
  "provider payouts", "process payouts", "manage payouts", "view payouts",
  "manage users", "user management",
  "manage complaints", "complaint management", "subscription plans", "featured listings",
  "manage subscriptions", "manage featured", "manage reports",
  "platform reports", "admin dashboard", "வகைகளை நிர்வகிக்க", "நிர்வாகி booking",
  "நிர்வாகி பரிவர்த்தனை", "நிர்வாகி payout"
];

function tokenDistance(left, right) {
  if (Math.abs(left.length - right.length) > 2) return 3;
  let previous = Array.from({ length: right.length + 1 }, (_item, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function isAdminWorkflowQuestion(question) {
  const normalized = question.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const questionTokens = normalized.split(" ").filter(token =>
    token && !["a", "an", "and", "can", "do", "for", "how", "i", "me", "my", "the", "to"].includes(token)
  );
  return adminRouteHints.some(hint => {
    const normalizedHint = hint.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
    if (` ${normalized} `.includes(` ${normalizedHint} `)) return true;
    const hintTokens = normalizedHint.split(" ").filter(Boolean);
    const matched = hintTokens.filter(hintToken => questionTokens.some(questionToken => {
      if (hintToken === questionToken) return true;
      const distance = tokenDistance(hintToken, questionToken);
      return distance <= (Math.max(hintToken.length, questionToken.length) > 7 ? 2 : 1);
    })).length;
    return hintTokens.length >= 2 && matched >= Math.max(2, Math.ceil(hintTokens.length * 0.66));
  });
}

function redactPersonalDetails(value) {
  return value
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/(?:\+?\d[\s().-]*){8,}/g, "[phone]");
}

async function askAdminWorkflow(question, previousIntent) {
  if (!auth) {
    return {
      text: "Admin workflow instructions require a signed-in Administrator account. Sign in with an admin account so the server can verify your role.",
      restricted: true
    };
  }
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    return {
      text: "Admin workflow instructions require a signed-in Administrator account. Sign in with an admin account so the server can verify your role.",
      restricted: true
    };
  }
  const token = await user.getIdToken();
  const response = await fetch(`${PAYMENT_API_BASE_URL}/api/assistant/ask`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      question: redactPersonalDetails(question),
      previousIntent: previousIntent.startsWith("admin-") ? previousIntent : ""
    })
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The secure admin help service returned an unreadable response.");
  }
  if (response.status === 401 || response.status === 403) {
    return {
      text: "Admin workflow instructions are available only to a signed-in Administrator account.",
      restricted: true
    };
  }
  if (!response.ok || typeof result?.text !== "string") {
    throw new Error(result?.error?.message || "The secure admin help service is unavailable.");
  }
  return result;
}

function createWidget() {
  if (document.getElementById("scAssistantRoot")) return;
  appendStylesheet();
  const assistantIconUrl = new URL("../images/skillconnect-ai-assistant.svg", import.meta.url).href;
  const root = document.createElement("div");
  root.id = "scAssistantRoot";
  root.innerHTML = `
    <button class="sc-assistant-toggle" type="button" aria-label="Open SkillConnect AI Assistant"
      aria-controls="scAssistantWindow" aria-expanded="false">
      <span class="sc-assistant-art" aria-hidden="true">
        <img class="sc-assistant-icon" src="${assistantIconUrl}" alt="" draggable="false">
        <span class="sc-assistant-hud">
          <span class="sc-assistant-ring sc-assistant-ring-one"></span>
          <span class="sc-assistant-ring sc-assistant-ring-two"></span>
          <span class="sc-assistant-ring sc-assistant-ring-three"></span>
          <span class="sc-assistant-segments"></span>
          <span class="sc-assistant-radials"></span>
          <span class="sc-assistant-scan"></span>
          <span class="sc-assistant-particles"><i></i><i></i><i></i><i></i></span>
          <span class="sc-assistant-waveform"><i></i><i></i><i></i><i></i><i></i></span>
        </span>
      </span>
    </button>
    <section class="sc-assistant-window" id="scAssistantWindow" aria-label="SkillConnect AI Assistant" hidden>
      <header class="sc-assistant-header">
        <div><strong>SkillConnect AI Assistant</strong><span>Service booking help</span></div>
        <div class="sc-assistant-actions">
          <button type="button" class="sc-assistant-clear" aria-label="Clear chat">Clear</button>
          <button type="button" class="sc-assistant-close" aria-label="Close assistant">×</button>
        </div>
      </header>
      <div class="sc-assistant-messages" role="log" aria-live="polite" aria-relevant="additions text"></div>
      <div class="sc-assistant-suggestions" aria-label="Suggested questions"></div>
      <form class="sc-assistant-form">
        <label class="sr-only" for="scAssistantInput">Ask SkillConnect assistant</label>
        <input id="scAssistantInput" maxlength="500" autocomplete="off"
          placeholder="Ask about SkillConnect..." required>
        <button type="submit" aria-label="Send message">Send</button>
      </form>
    </section>`;
  document.body.append(root);
  initializeWidget(root);
}

function appendMessage(container, role, text, typing = false) {
  const message = document.createElement("div");
  message.className = `sc-assistant-message ${role === "user" ? "is-user" : "is-assistant"}`;
  if (typing) {
    message.classList.add("is-typing");
    message.setAttribute("aria-label", "SkillConnect AI Assistant is typing");
    message.innerHTML = "<span></span><span></span><span></span>";
  } else {
    message.textContent = text;
  }
  container.append(message);
  container.scrollTop = container.scrollHeight;
  return message;
}

function renderHistory(container, history) {
  container.replaceChildren();
  if (!history.length) {
    appendMessage(container, "assistant", welcomeMessage);
    return;
  }
  history.forEach(item => appendMessage(container, item.role, item.text));
}

function initializeWidget(root) {
  const toggle = root.querySelector(".sc-assistant-toggle");
  const panel = root.querySelector(".sc-assistant-window");
  const close = root.querySelector(".sc-assistant-close");
  const clear = root.querySelector(".sc-assistant-clear");
  const messages = root.querySelector(".sc-assistant-messages");
  const form = root.querySelector(".sc-assistant-form");
  const input = root.querySelector("#scAssistantInput");
  const suggestions = root.querySelector(".sc-assistant-suggestions");
  let closeTimer;
  toggle.classList.add("is-idle");
  let activeHistoryKey = `${historyKey}_guest`;
  let history = safeHistory(activeHistoryKey);
  let previousIntent = "";
  let submitting = false;
  renderHistory(messages, history);

  async function loadCurrentUserHistory() {
    let uid = "guest";
    if (auth) {
      await auth.authStateReady();
      uid = auth.currentUser?.uid || "guest";
    }
    const nextKey = `${historyKey}_${uid}`;
    if (nextKey !== activeHistoryKey) {
      activeHistoryKey = nextKey;
      history = safeHistory(activeHistoryKey);
      try {
        previousIntent = sessionStorage.getItem(`${activeHistoryKey}_context`) || "";
      } catch {
        previousIntent = "";
      }
      renderHistory(messages, history);
      suggestions.hidden = history.length > 0;
    }
  }
  loadCurrentUserHistory().catch(error => {
    console.error("Could not load assistant session history:", error);
  });

  [
    { label: "Find a Service", question: "How do I find a service provider?" },
    { label: "Book a Provider", question: "How do I request a service visit?" },
    { label: "My Bookings", question: "How can I track my booking?" },
    { label: "Contact Support", question: "How do I contact support?" }
  ].forEach(({ label, question }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => submitQuestion(question));
    suggestions.append(button);
  });

  function setOpen(open) {
    clearTimeout(closeTimer);
    panel.setAttribute("aria-hidden", String(!open));
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close SkillConnect AI Assistant" : "Open SkillConnect AI Assistant");
    if (open) {
      positionPanel();
      panel.hidden = false;
      panel.classList.remove("is-closing");
      requestAnimationFrame(() => panel.classList.add("is-open"));
      messages.scrollTop = messages.scrollHeight;
      input.focus();
    } else {
      panel.classList.remove("is-open");
      panel.classList.add("is-closing");
      closeTimer = setTimeout(() => {
        panel.hidden = true;
        panel.classList.remove("is-closing");
      }, 230);
      toggle.focus();
    }
  }

  function positionPanel() {
    const launcher = root.getBoundingClientRect();
    const panelWidth = Math.max(0, Math.min(410, window.innerWidth - 32));
    const panelHeight = window.innerWidth <= 520
      ? Math.max(300, Math.min(590, window.innerHeight * .72))
      : Math.max(340, Math.min(590, window.innerHeight - 120));
    const left = Math.max(16, Math.min(launcher.right - panelWidth, window.innerWidth - panelWidth - 16));
    const top = launcher.top - panelHeight - 16 >= 16
      ? launcher.top - panelHeight - 16
      : Math.min(launcher.bottom + 16, window.innerHeight - panelHeight - 16);
    panel.style.left = `${left - launcher.left}px`;
    panel.style.right = "auto";
    panel.style.top = `${top - launcher.top}px`;
    panel.style.bottom = "auto";
  }

  window.addEventListener("resize", () => {
    if (!panel.hidden) positionPanel();
  });

  async function submitQuestion(rawQuestion) {
    const question = String(rawQuestion || "").trim();
    if (!question || submitting) return;
    submitting = true;
    toggle.classList.remove("is-idle");
    toggle.classList.add("is-processing");
    input.disabled = true;
    form.querySelector("button[type=submit]").disabled = true;
    try {
      await loadCurrentUserHistory();
    } catch (error) {
      console.error("Could not identify the assistant session:", error);
    }
    suggestions.hidden = true;
    appendMessage(messages, "user", question);
    history.push({ role: "user", text: question });
    storeHistory(activeHistoryKey, history, previousIntent);
    input.value = "";
    const typing = appendMessage(messages, "assistant", "", true);
    try {
      const currentMatch = searchKnowledge(question);
      const needsAdminAnswer = isAdminWorkflowQuestion(question)
        || (!currentMatch && previousIntent.startsWith("admin-"));
      let result;
      if (needsAdminAnswer) {
        try {
          result = await askAdminWorkflow(question, previousIntent);
          if (result.restricted && currentMatch) {
            result = answerQuestion(question, { previousIntent });
          }
        } catch (error) {
          console.error("Could not get secure administrator instructions:", error);
          result = {
            text: "I couldn't connect to the secure admin help service. Admin answers are kept server-side; please retry when the website API is available.",
            intentId: "",
            restricted: true
          };
        }
      } else {
        result = answerQuestion(question, { role: "guest", previousIntent });
      }
      await new Promise(resolve => setTimeout(resolve, 220));
      typing.remove();
      appendMessage(messages, "assistant", result.text);
      if (result.intentId) previousIntent = result.intentId;
      history.push({ role: "assistant", text: result.text });
      storeHistory(activeHistoryKey, history, previousIntent);
    } catch (error) {
      console.error("SkillConnect assistant could not verify the account role:", error);
      typing.remove();
      const errorText = "I couldn't verify your account role right now. You can still ask about public customer/provider workflows; please retry admin questions after reconnecting.";
      appendMessage(messages, "assistant", errorText);
      history.push({ role: "assistant", text: errorText });
      storeHistory(activeHistoryKey, history, previousIntent);
    } finally {
      submitting = false;
      toggle.classList.remove("is-processing");
      toggle.classList.add("is-idle");
      input.disabled = false;
      form.querySelector("button[type=submit]").disabled = false;
      input.focus();
    }
  }

  toggle.addEventListener("click", () => setOpen(!panel.classList.contains("is-open")));
  close.addEventListener("click", () => setOpen(false));
  clear.addEventListener("click", () => {
    history = [];
    previousIntent = "";
    storeHistory(activeHistoryKey, history, previousIntent);
    renderHistory(messages, history);
    suggestions.hidden = false;
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    submitQuestion(input.value);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", createWidget, { once: true });
} else {
  createWidget();
}
