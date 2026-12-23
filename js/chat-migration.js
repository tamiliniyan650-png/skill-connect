const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const LEGACY_ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;

export function conversationDocumentId(customerId, providerId) {
  if (!UID_PATTERN.test(customerId) || !UID_PATTERN.test(providerId)) {
    throw new Error("Conversation participants must have valid Firebase UIDs.");
  }
  return `chat_${customerId}_${providerId}`;
}

export function legacyMessageDocumentId(conversationId, legacyMessageId) {
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(conversationId) || !LEGACY_ID_PATTERN.test(legacyMessageId)) {
    throw new Error("Legacy conversation or message ID is invalid.");
  }
  return `legacy_${conversationId}_${legacyMessageId}`;
}

export function selectLegacyMessages(conversation, customerId, providerId, importingUid) {
  if (!conversation
    || conversation.customerId !== customerId
    || conversation.providerId !== providerId
    || ![customerId, providerId].includes(importingUid)) {
    return { messages: [], skipped: Array.isArray(conversation?.messages) ? conversation.messages.length : 0 };
  }

  const legacyMessages = Array.isArray(conversation.messages) ? conversation.messages : [];
  const messages = [];
  let skipped = 0;
  for (const item of legacyMessages) {
    if (!item
      || item.sender !== importingUid
      || typeof item.id !== "string"
      || !LEGACY_ID_PATTERN.test(item.id)
      || typeof item.text !== "string"
      || !item.text.trim()
      || item.text.trim().length > 4000
      || typeof item.createdAt !== "string"
      || Number.isNaN(Date.parse(item.createdAt))) {
      skipped += 1;
      continue;
    }
    messages.push({
      legacyId: item.id,
      message: item.text.trim(),
      createdAt: new Date(item.createdAt)
    });
  }
  return { messages, skipped };
}
