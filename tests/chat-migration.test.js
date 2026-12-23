import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conversationDocumentId,
  legacyMessageDocumentId,
  selectLegacyMessages
} from "../js/chat-migration.js";

test("conversation and imported message IDs are deterministic", () => {
  const conversationId = conversationDocumentId("customer_1", "provider_1");
  assert.equal(conversationId, "chat_customer_1_provider_1");
  assert.equal(
    legacyMessageDocumentId(conversationId, "MSG123"),
    legacyMessageDocumentId(conversationId, "MSG123")
  );
  assert.notEqual(
    legacyMessageDocumentId(conversationId, "MSG123"),
    legacyMessageDocumentId(conversationId, "MSG124")
  );
  assert.throws(() => conversationDocumentId("bad/uid", "provider_1"));
  assert.throws(() => legacyMessageDocumentId(conversationId, "bad/message"));
});

test("migration selects only valid legacy messages authored by the signed-in participant", () => {
  const conversation = {
    customerId: "customer_1",
    providerId: "provider_1",
    messages: [
      { id: "MSG1", sender: "customer_1", text: "  Customer message ", createdAt: "2024-01-01T10:00:00Z" },
      { id: "MSG2", sender: "provider_1", text: "Provider message", createdAt: "2024-01-01T10:01:00Z" },
      { id: "MSG3", sender: "other_user", text: "Unrelated message", createdAt: "2024-01-01T10:02:00Z" },
      { id: "MSG4", sender: "customer_1", text: "<empty>", createdAt: "not-a-date" },
      { id: "MSG5", sender: "customer_1", text: "A".repeat(4001), createdAt: "2024-01-01T10:03:00Z" }
    ]
  };
  const selected = selectLegacyMessages(conversation, "customer_1", "provider_1", "customer_1");
  assert.equal(selected.messages.length, 1);
  assert.equal(selected.messages[0].legacyId, "MSG1");
  assert.equal(selected.messages[0].message, "Customer message");
  assert.equal(selected.skipped, 4);

  const unrelated = selectLegacyMessages(conversation, "other_user", "provider_1", "other_user");
  assert.equal(unrelated.messages.length, 0);
  assert.equal(unrelated.skipped, conversation.messages.length);
});
