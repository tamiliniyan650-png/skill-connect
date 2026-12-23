import { getSession, read } from "./app.js";
import { auth, db } from "./firebase-config.js";
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { createChatNotification } from "./notifications.js";
import {
  conversationDocumentId,
  legacyMessageDocumentId,
  selectLegacyMessages
} from "./chat-migration.js";

function requireFirebase() {
  if (!auth || !db) throw new Error("Firebase is not initialized. Check js/firebase-config.js.");
}

async function authenticatedUser() {
  requireFirebase();
  await auth.authStateReady();
  const user = auth.currentUser;
  const session = getSession();
  if (!user || !session?.uid || user.uid !== session.uid) {
    throw new Error("Your Firebase sign-in has expired. Sign in again to use messages.");
  }
  return { user, session };
}

function sortedByLastMessage(items) {
  return items.sort((left, right) => {
    const leftTime = left.lastMessageAt?.toMillis?.() || 0;
    const rightTime = right.lastMessageAt?.toMillis?.() || 0;
    return rightTime - leftTime;
  });
}

export async function openConversation(providerId, options = {}) {
  const { user, session } = await authenticatedUser();
  if (session.role !== "Customer") throw new Error("Only customers can start a provider conversation.");
  if (typeof providerId !== "string" || !providerId || providerId === user.uid) {
    throw new Error("Choose a valid service provider.");
  }
  const conversationId = conversationDocumentId(user.uid, providerId);
  const reference = doc(db, "conversations", conversationId);
  const customerName = String(session.name || user.displayName || "Customer").trim().slice(0, 120) || "Customer";
  const providerName = String(options.providerName || "Provider").trim().slice(0, 120) || "Provider";
  let conversation;

  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(reference);
    if (snapshot.exists()) {
      conversation = { ...snapshot.data(), id: snapshot.id };
      if (conversation.customerId !== user.uid || conversation.providerId !== providerId) {
        throw new Error("This conversation does not belong to these participants.");
      }
      return;
    }
    const created = {
      conversationId,
      customerId: user.uid,
      providerId,
      bookingId: String(options.bookingId || ""),
      participants: [user.uid, providerId],
      customerName,
      providerName,
      lastMessage: "",
      lastMessageAt: serverTimestamp(),
      lastMessageId: "",
      createdAt: serverTimestamp()
    };
    transaction.set(reference, created);
    conversation = { ...created, id: conversationId };
  });
  return conversation;
}

export function watchConversations(uid, role, onUpdate, onError = console.error) {
  requireFirebase();
  if (!["Customer", "Service Provider"].includes(role)) {
    throw new Error("This account cannot access conversations.");
  }
  let unsubscribeSnapshot = () => {};
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    unsubscribeSnapshot();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match these conversations."));
      return;
    }
    unsubscribeSnapshot = onSnapshot(
      query(collection(db, "conversations"), where("participants", "array-contains", uid)),
      snapshot => onUpdate(sortedByLastMessage(
        snapshot.docs.map(item => ({ ...item.data(), id: item.id }))
      )),
      onError
    );
  }, onError);
  return () => {
    unsubscribeAuth();
    unsubscribeSnapshot();
  };
}

export function watchMessages(conversationId, uid, onUpdate, onError = console.error) {
  requireFirebase();
  let unsubscribeSnapshot = () => {};
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    unsubscribeSnapshot();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match this conversation."));
      return;
    }
    unsubscribeSnapshot = onSnapshot(
      query(
        collection(db, "conversations", conversationId, "messages"),
        orderBy("createdAt", "asc")
      ),
      snapshot => onUpdate(snapshot.docs.map(item => ({ ...item.data(), id: item.id }))),
      onError
    );
  }, onError);
  return () => {
    unsubscribeAuth();
    unsubscribeSnapshot();
  };
}

export async function sendMessage(conversationId, text) {
  const { user, session } = await authenticatedUser();
  const message = String(text || "").trim();
  if (!message) throw new Error("Enter a message.");
  if (message.length > 4000) throw new Error("Messages must be 4,000 characters or fewer.");
  const conversationRef = doc(db, "conversations", conversationId);
  const messageRef = doc(collection(db, "conversations", conversationId, "messages"));
  let notificationError = null;
  let conversation;
  const messageData = {
    conversationId,
    messageId: messageRef.id,
    senderId: user.uid,
    receiverId: "",
    message,
    createdAt: serverTimestamp(),
    read: false,
    messageType: "text"
  };

  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(conversationRef);
    if (!snapshot.exists()) throw new Error("Conversation not found.");
    conversation = { ...snapshot.data(), id: snapshot.id };
    if (conversation.conversationId !== conversationId
      || ![conversation.customerId, conversation.providerId].includes(user.uid)) {
      throw new Error("You are not a participant in this conversation.");
    }
    const receiverId = user.uid === conversation.customerId
      ? conversation.providerId
      : conversation.customerId;
    messageData.receiverId = receiverId;
    transaction.set(messageRef, messageData);
    transaction.update(conversationRef, {
      lastMessage: message,
      lastMessageAt: serverTimestamp(),
      lastMessageId: messageRef.id
    });
  });

  try {
    await createChatNotification({
      conversation,
      message: { ...messageData, id: messageRef.id },
      senderName: session.name || user.displayName || "SkillConnect user"
    });
  } catch (error) {
    console.error("Message was saved, but its notification could not be created:", error);
    notificationError = error;
  }
  return { id: messageRef.id, notificationError };
}

export async function markMessagesRead(messages, uid) {
  const { user } = await authenticatedUser();
  if (user.uid !== uid) throw new Error("The signed-in account does not match these messages.");
  const unread = messages.filter(item => item.receiverId === uid && !item.read);
  await Promise.all(unread.map(item => updateDoc(
    doc(db, "conversations", item.conversationId, "messages", item.id),
    { read: true }
  )));
}

export async function migrateLegacyConversations() {
  const { user, session } = await authenticatedUser();
  const result = { imported: 0, alreadyPresent: 0, skipped: 0, errors: [], retainedLocalCopy: true };
  if (!["Customer", "Service Provider"].includes(session.role)) {
    return { ...result, skipped: 1 };
  }
  const legacyConversations = read("skillconnect_conversations");
  const providerConversationSnapshots = session.role === "Service Provider"
    ? await getDocs(query(collection(db, "conversations"), where("participants", "array-contains", user.uid)))
    : null;
  const providerConversationsById = new Map(
    providerConversationSnapshots?.docs.map(snapshot => [snapshot.id, snapshot]) || []
  );

  for (const legacy of legacyConversations) {
    const customerId = legacy?.customerId;
    const providerId = legacy?.providerId;
    const ownConversation = session.role === "Customer"
      ? customerId === user.uid
      : providerId === user.uid;
    if (!ownConversation || typeof customerId !== "string" || typeof providerId !== "string") {
      result.skipped += Array.isArray(legacy?.messages) ? legacy.messages.length || 1 : 1;
      continue;
    }

    let conversationId;
    try {
      conversationId = conversationDocumentId(customerId, providerId);
      let reference = doc(db, "conversations", conversationId);
      let snapshot = session.role === "Customer"
        ? await getDoc(reference)
        : providerConversationsById.get(conversationId) || null;

      if (session.role === "Customer") {
        const providerSnapshot = await getDoc(doc(db, "providers", providerId));
        if (!providerSnapshot.exists()
          || providerSnapshot.data().approvalStatus !== "approved"
          || providerSnapshot.data().verificationStatus !== "verified") {
          result.skipped += Array.isArray(legacy.messages) ? legacy.messages.length || 1 : 1;
          continue;
        }
        if (!snapshot.exists()) {
          const providerName = String(providerSnapshot.data().name || "Provider").slice(0, 120);
          await openConversation(providerId, {
            providerName,
            bookingId: typeof legacy.bookingId === "string" ? legacy.bookingId : ""
          });
          snapshot = await getDoc(reference);
        }
      } else if (!snapshot?.exists()) {
        result.skipped += Array.isArray(legacy.messages) ? legacy.messages.length || 1 : 1;
        continue;
      }

      if (!snapshot?.exists()
        || snapshot.data().customerId !== customerId
        || snapshot.data().providerId !== providerId
        || !snapshot.data().participants?.includes(user.uid)) {
        result.skipped += Array.isArray(legacy.messages) ? legacy.messages.length || 1 : 1;
        continue;
      }

      const selected = selectLegacyMessages(legacy, customerId, providerId, user.uid);
      result.skipped += selected.skipped;
      for (const item of selected.messages) {
        const messageId = legacyMessageDocumentId(conversationId, item.legacyId);
        const messageRef = doc(db, "conversations", conversationId, "messages", messageId);
        const receiverId = user.uid === customerId ? providerId : customerId;
        const createdAt = Timestamp.fromDate(item.createdAt);
        let imported = false;
        await runTransaction(db, async transaction => {
          const [existingMessage, currentConversation] = await Promise.all([
            transaction.get(messageRef),
            transaction.get(reference)
          ]);
          if (existingMessage.exists()) return;
          if (!currentConversation.exists()
            || currentConversation.data().customerId !== customerId
            || currentConversation.data().providerId !== providerId) {
            throw new Error("The legacy conversation participants could not be validated.");
          }
          transaction.set(messageRef, {
            conversationId,
            messageId,
            senderId: user.uid,
            receiverId,
            message: item.message,
            createdAt,
            read: false,
            messageType: "legacy",
            legacyMessageId: item.legacyId
          });
          transaction.update(reference, {
            lastMessage: item.message,
            lastMessageAt: serverTimestamp(),
            lastMessageId: messageId
          });
          imported = true;
        });
        if (imported) result.imported += 1;
        else result.alreadyPresent += 1;
      }
    } catch (error) {
      result.errors.push({
        conversationId: typeof conversationId === "string" ? conversationId : "",
        message: error?.message || "Legacy conversation could not be imported."
      });
    }
  }
  return result;
}
