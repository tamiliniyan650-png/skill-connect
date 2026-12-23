import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "firebase/firestore";

const projectId = "demo-skillconnect-chat-rules";
let testEnvironment;
let fixtureNumber = 0;

async function seedFixture() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  const customerId = `chat-customer-${suffix}`;
  const providerId = `chat-provider-${suffix}`;
  const otherId = `chat-other-${suffix}`;
  const conversationId = `chat_${customerId}_${providerId}`;
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, "users", customerId), { role: "Customer" }),
      setDoc(doc(db, "users", providerId), { role: "Service Provider" }),
      setDoc(doc(db, "users", otherId), { role: "Customer" }),
      setDoc(doc(db, "providers", providerId), {
        approvalStatus: "approved",
        verificationStatus: "verified"
      })
    ]);
  });
  return {
    customerId,
    providerId,
    otherId,
    conversationId,
    customerDb: testEnvironment.authenticatedContext(customerId).firestore(),
    providerDb: testEnvironment.authenticatedContext(providerId).firestore(),
    otherDb: testEnvironment.authenticatedContext(otherId).firestore()
  };
}

function conversation(fixture) {
  return {
    conversationId: fixture.conversationId,
    customerId: fixture.customerId,
    providerId: fixture.providerId,
    bookingId: "",
    participants: [fixture.customerId, fixture.providerId],
    customerName: "Customer One",
    providerName: "Provider One",
    lastMessage: "",
    lastMessageAt: serverTimestamp(),
    lastMessageId: "",
    createdAt: serverTimestamp()
  };
}

async function createConversation(fixture) {
  await assertSucceeds(runTransaction(fixture.customerDb, async transaction => {
    const reference = doc(fixture.customerDb, "conversations", fixture.conversationId);
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists()) transaction.set(reference, conversation(fixture));
  }));
}

async function sendMessage(fixture, sender = "customer", messageId = "message-one", text = "Hello") {
  const senderId = sender === "customer" ? fixture.customerId : fixture.providerId;
  const receiverId = sender === "customer" ? fixture.providerId : fixture.customerId;
  const db = sender === "customer" ? fixture.customerDb : fixture.providerDb;
  const messageRef = doc(db, "conversations", fixture.conversationId, "messages", messageId);
  const batch = writeBatch(db);
  batch.set(messageRef, {
    conversationId: fixture.conversationId,
    messageId,
    senderId,
    receiverId,
    message: text,
    createdAt: serverTimestamp(),
    read: false,
    messageType: "text"
  });
  batch.update(doc(db, "conversations", fixture.conversationId), {
    lastMessage: text,
    lastMessageAt: serverTimestamp(),
    lastMessageId: messageId
  });
  await assertSucceeds(batch.commit());
  return { messageId, senderId, receiverId, text };
}

function chatNotification(fixture, message, recipientId = message.receiverId) {
  const role = recipientId === fixture.customerId ? "customer" : "provider";
  return {
    userId: recipientId,
    title: "New message from sender",
    message: message.text,
    type: "CHAT_MESSAGE",
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId: fixture.conversationId,
    relatedType: "CHAT",
    actorId: message.senderId,
    actionUrl: `../${role}/chat.html?conversationId=${fixture.conversationId}`,
    messageId: message.messageId
  };
}

before(async () => {
  const rules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: { rules }
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

test("only the customer can create a conversation with an approved provider", async () => {
  const fixture = await seedFixture();
  const missingConversation = await assertSucceeds(getDoc(
    doc(fixture.customerDb, "conversations", "chat_not-created-yet")
  ));
  assert.equal(missingConversation.exists(), false);
  await createConversation(fixture);
  await assertFails(setDoc(
    doc(fixture.providerDb, "conversations", `chat_${fixture.providerId}_${fixture.otherId}`),
    {
      ...conversation(fixture),
      conversationId: `chat_${fixture.providerId}_${fixture.otherId}`,
      customerId: fixture.providerId,
      providerId: fixture.otherId,
      participants: [fixture.providerId, fixture.otherId]
    }
  ));
  await assertFails(setDoc(
    doc(fixture.customerDb, "conversations", `chat_${fixture.customerId}_unverified-provider`),
    {
      ...conversation(fixture),
      conversationId: `chat_${fixture.customerId}_unverified-provider`,
      providerId: "unverified-provider",
      participants: [fixture.customerId, "unverified-provider"]
    }
  ));
});

test("conversation and message reads are limited to participants", async () => {
  const fixture = await seedFixture();
  await createConversation(fixture);
  await sendMessage(fixture);

  await assertSucceeds(getDoc(doc(fixture.customerDb, "conversations", fixture.conversationId)));
  await assertSucceeds(getDoc(doc(fixture.providerDb, "conversations", fixture.conversationId)));
  await assertFails(getDoc(doc(fixture.otherDb, "conversations", fixture.conversationId)));
  await assertSucceeds(getDoc(doc(
    fixture.providerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    "message-one"
  )));
  await assertFails(getDoc(doc(
    fixture.otherDb,
    "conversations",
    fixture.conversationId,
    "messages",
    "message-one"
  )));

  const providerConversations = await assertSucceeds(getDocs(query(
    collection(fixture.providerDb, "conversations"),
    where("participants", "array-contains", fixture.providerId)
  )));
  assert.equal(providerConversations.size, 1);
  const unrelatedConversations = await assertSucceeds(getDocs(query(
    collection(fixture.otherDb, "conversations"),
    where("participants", "array-contains", fixture.otherId)
  )));
  assert.equal(unrelatedConversations.size, 0);
});

test("message sender, receiver, ownership, and read receipts are enforced", async () => {
  const fixture = await seedFixture();
  await createConversation(fixture);
  const message = await sendMessage(fixture);
  const messageRef = doc(
    fixture.customerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    message.messageId
  );
  await assertFails(updateDoc(messageRef, { senderId: fixture.providerId }));
  await assertFails(updateDoc(messageRef, { message: "Edited message" }));
  await assertFails(updateDoc(messageRef, { read: true }));
  await assertFails(setDoc(doc(
    fixture.otherDb,
    "conversations",
    fixture.conversationId,
    "messages",
    "forged-message"
  ), {
    conversationId: fixture.conversationId,
    messageId: "forged-message",
    senderId: fixture.customerId,
    receiverId: fixture.providerId,
    message: "Forged sender",
    createdAt: serverTimestamp(),
    read: false,
    messageType: "text"
  }));
  await assertFails(setDoc(doc(
    fixture.customerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    "wrong-receiver"
  ), {
    conversationId: fixture.conversationId,
    messageId: "wrong-receiver",
    senderId: fixture.customerId,
    receiverId: fixture.otherId,
    message: "Wrong recipient",
    createdAt: serverTimestamp(),
    read: false,
    messageType: "text"
  }));

  await assertSucceeds(updateDoc(doc(
    fixture.providerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    message.messageId
  ), { read: true }));

  const reply = await sendMessage(fixture, "provider", "provider-reply", "Reply from provider");
  await assertSucceeds(getDoc(doc(
    fixture.customerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    reply.messageId
  )));
  await assertSucceeds(updateDoc(doc(
    fixture.customerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    reply.messageId
  ), { read: true }));
});

test("chat notifications are message-bound, recipient-only, and non-duplicating", async () => {
  const fixture = await seedFixture();
  await createConversation(fixture);
  const message = await sendMessage(fixture);
  const notificationId = `CHAT_MESSAGE_${fixture.conversationId}_${message.messageId}`;
  const notificationRef = doc(fixture.customerDb, "notifications", notificationId);

  await assertSucceeds(setDoc(notificationRef, chatNotification(fixture, message)));
  await assertSucceeds(getDoc(doc(fixture.providerDb, "notifications", notificationId)));
  await assertFails(getDoc(doc(fixture.customerDb, "notifications", notificationId)));
  await assertFails(setDoc(notificationRef, chatNotification(fixture, message)));
  await assertFails(setDoc(doc(fixture.customerDb, "notifications", "forged-chat"), {
    ...chatNotification(fixture, message, fixture.customerId),
    userId: fixture.customerId
  }));

  const reply = await sendMessage(fixture, "provider", "provider-notification-message", "Provider reply");
  const replyNotificationId = `CHAT_MESSAGE_${fixture.conversationId}_${reply.messageId}`;
  await assertSucceeds(setDoc(
    doc(fixture.providerDb, "notifications", replyNotificationId),
    chatNotification(fixture, reply)
  ));
  await assertSucceeds(getDoc(doc(fixture.customerDb, "notifications", replyNotificationId)));
  await assertFails(getDoc(doc(fixture.providerDb, "notifications", replyNotificationId)));
});

test("legacy messages require deterministic IDs and the authenticated sender", async () => {
  const fixture = await seedFixture();
  await createConversation(fixture);
  const legacyId = "legacy_" + fixture.conversationId + "_MSG123";
  const messageRef = doc(
    fixture.customerDb,
    "conversations",
    fixture.conversationId,
    "messages",
    legacyId
  );
  const batch = writeBatch(fixture.customerDb);
  batch.set(messageRef, {
    conversationId: fixture.conversationId,
    messageId: legacyId,
    senderId: fixture.customerId,
    receiverId: fixture.providerId,
    message: "Imported local message",
    createdAt: new Date("2024-01-01T10:00:00.000Z"),
    read: false,
    messageType: "legacy",
    legacyMessageId: "MSG123"
  });
  batch.update(doc(fixture.customerDb, "conversations", fixture.conversationId), {
    lastMessage: "Imported local message",
    lastMessageAt: serverTimestamp(),
    lastMessageId: legacyId
  });
  await assertSucceeds(batch.commit());

  const duplicate = writeBatch(fixture.customerDb);
  duplicate.set(messageRef, {
    conversationId: fixture.conversationId,
    messageId: legacyId,
    senderId: fixture.customerId,
    receiverId: fixture.providerId,
    message: "Imported local message",
    createdAt: new Date("2024-01-01T10:00:00.000Z"),
    read: false,
    messageType: "legacy",
    legacyMessageId: "MSG123"
  });
  duplicate.update(doc(fixture.customerDb, "conversations", fixture.conversationId), {
    lastMessage: "Imported local message",
    lastMessageAt: serverTimestamp(),
    lastMessageId: legacyId
  });
  await assertFails(duplicate.commit());
});
