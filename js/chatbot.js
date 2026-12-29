import { skillConnectKnowledge } from "./chatbot-knowledge.js";
import { isContextualQuestion, isTamilQuestion, searchIntents } from "./chatbot-search.js";

export function searchKnowledge(question) {
  return searchIntents(question, skillConnectKnowledge);
}

function unknownReply(language, nearestIntent) {
  const suggestion = nearestIntent
    ? ` Did you mean “${nearestIntent.intent.title}”?`
    : "";
  return language === "tamil"
    ? `இந்த குறிப்பிட்ட workflow பற்றிய உறுதிப்படுத்தப்பட்ட தகவல் அறிவுத் தொகுப்பில் இல்லை.${suggestion} Customer: Explore, bookings, quotations, payments. Provider: verification, gallery, availability, earnings. துல்லியமான feature பெயரைச் சொல்லி மீண்டும் கேளுங்கள்.`
    : `I don't have confirmed instructions for that exact workflow in the current website knowledge.${suggestion} I can help with Explore, bookings, quotations, payments, provider verification, Project Gallery, availability, earnings, notifications and messaging. Tell me the page or action you're trying to use.`;
}

export function answerQuestion(question, { previousIntent = "" } = {}) {
  const language = isTamilQuestion(question) ? "tamil" : "english";
  const match = searchKnowledge(question);
  const isContextual = isContextualQuestion(question);
  const contextualIntent = isContextual && previousIntent
    ? skillConnectKnowledge.find(item => item.id === previousIntent)
    : null;
  const intent = contextualIntent && (!match || match.score < 0.75)
    ? contextualIntent
    : match?.intent;

  if (!intent) {
    return {
      text: unknownReply(language, match),
      intentId: "",
      language,
      restricted: false,
      matched: false
    };
  }

  const answer = language === "tamil" && intent.answerTamil
    ? intent.answerTamil
    : intent.answer;
  const text = isContextual && previousIntent === intent.id && (!match || match.score < 0.75)
    ? (language === "tamil" ? `${intent.title} பற்றிய தகவல்:\n${answer}` : `For ${intent.title}:\n${answer}`)
    : answer;

  return {
    text,
    intentId: intent.id,
    language,
    matched: true
  };
}

export { skillConnectKnowledge };
