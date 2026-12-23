import { auth, db } from "./firebase-config.js";
import {
  collection, doc, onSnapshot, query, serverTimestamp,
  setDoc, updateDoc, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

function createdAtMillis(value) {
  if (typeof value?.toMillis === "function") return value.toMillis();
  const parsed = new Date(value || 0).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function watchFirestoreNotifications(uid, onUpdate, onError = console.error) {
  if (!auth || !db) {
    onError(new Error("Firebase is not initialized."));
    return () => {};
  }
  let unsubscribeSnapshot = () => {};
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    unsubscribeSnapshot();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match these notifications."));
      return;
    }
    unsubscribeSnapshot = onSnapshot(
      query(
        collection(db, "notifications"),
        where("userId", "==", uid)
      ),
      snapshot => onUpdate(snapshot.docs
        .map(item => ({ ...item.data(), id: item.id }))
        .sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt))),
      onError
    );
  }, onError);
  return () => {
    unsubscribeAuth();
    unsubscribeSnapshot();
  };
}

export async function markFirestoreNotificationsRead(notifications) {
  if (!auth || !db) throw new Error("Firebase is not initialized.");
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before updating notifications.");
  const unread = notifications.filter(item => item.userId === user.uid && !item.read);
  await Promise.all(unread.map(item => updateDoc(doc(db, "notifications", item.id), {
    read: true,
    updatedAt: serverTimestamp()
  })));
}

export async function createChatNotification({ conversation, message, senderName }) {
  if (!auth || !db) throw new Error("Firebase is not initialized.");
  await auth.authStateReady();
  const sender = auth.currentUser;
  if (!sender || sender.uid !== message.senderId) {
    throw new Error("The signed-in account does not match the message sender.");
  }
  if (!conversation
    || conversation.conversationId !== message.conversationId
    || ![conversation.customerId, conversation.providerId].includes(sender.uid)) {
    throw new Error("The message conversation participants could not be verified.");
  }
  const recipientId = sender.uid === conversation.customerId
    ? conversation.providerId
    : conversation.customerId;
  if (message.receiverId !== recipientId || recipientId === sender.uid) {
    throw new Error("The message recipient could not be verified.");
  }
  const cleanSenderName = String(senderName || "SkillConnect user").trim().slice(0, 100);
  const preview = String(message.message || "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (!preview) throw new Error("A chat notification requires a message preview.");
  const notificationId = `CHAT_MESSAGE_${conversation.conversationId}_${message.id}`;
  const recipientRole = recipientId === conversation.customerId ? "customer" : "provider";
  await setDoc(doc(db, "notifications", notificationId), {
    userId: recipientId,
    title: `New message from ${cleanSenderName}`,
    message: preview,
    type: "CHAT_MESSAGE",
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    relatedId: conversation.conversationId,
    relatedType: "CHAT",
    actorId: sender.uid,
    actionUrl: `../${recipientRole}/chat.html?conversationId=${encodeURIComponent(conversation.conversationId)}`,
    messageId: message.id
  });
}
