import { auth, db } from "./firebase-config.js";
import { PAYMENT_API_BASE_URL } from "./payment-config.js";
import {
  collection, doc, getDoc, onSnapshot, query, serverTimestamp,
  updateDoc, where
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
  let unsubscribeSnapshots = [];
  let notificationRows = [];
  let announcementRows = [];
  const stopSnapshots = () => {
    unsubscribeSnapshots.forEach(unsubscribe => unsubscribe());
    unsubscribeSnapshots = [];
  };
  const publish = () => onUpdate([...notificationRows, ...announcementRows]
    .sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt)));
  const unsubscribeAuth = onAuthStateChanged(auth, user => {
    stopSnapshots();
    if (!user || user.uid !== uid) {
      onError(new Error("The signed-in account does not match these notifications."));
      return;
    }
    notificationRows = [];
    announcementRows = [];
    const stopNotifications = onSnapshot(
      query(collection(db, "notifications"), where("userId", "==", uid)),
      snapshot => {
        notificationRows = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
        publish();
      },
      onError
    );
    unsubscribeSnapshots.push(stopNotifications);
    getDoc(doc(db, "users", uid)).then(userProfile => {
      if (!userProfile.exists() || auth.currentUser?.uid !== uid) {
        throw new Error("The signed-in SkillConnect profile could not be verified.");
      }
      const settingsCollection = userProfile.data().role === "Customer"
        ? "userSettings"
        : userProfile.data().role === "Service Provider" ? "providerSettings" : "";
      if (!settingsCollection) {
        publish();
        return;
      }
      let unsubscribeAnnouncement = () => {};
      const settingsUnsubscribe = onSnapshot(doc(db, settingsCollection, uid), snapshot => {
        unsubscribeAnnouncement();
        unsubscribeAnnouncement = () => {};
        const enabled = snapshot.data()?.notificationPreferences?.generalAnnouncements !== false;
        if (!enabled) {
          announcementRows = [];
          publish();
          return;
        }
        unsubscribeAnnouncement = onSnapshot(
          query(collection(db, "platformAnnouncements"), where("visible", "==", true)),
          announcements => {
            const now = Date.now();
            announcementRows = announcements.docs.flatMap(item => {
              const announcement = item.data();
              const startsAt = createdAtMillis(announcement.startsAt);
              const endsAt = announcement.endsAt ? createdAtMillis(announcement.endsAt) : 0;
              if (startsAt > now || (endsAt && endsAt <= now)) return [];
              return [{
                ...announcement,
                id: `announcement:${item.id}`,
                userId: uid,
                type: "PLATFORM_ANNOUNCEMENT",
                read: true,
                isAnnouncement: true
              }];
            });
            publish();
          },
          onError
        );
      }, onError);
      unsubscribeSnapshots.push(() => unsubscribeAnnouncement());
      unsubscribeSnapshots.push(settingsUnsubscribe);
    }).catch(onError);
  }, onError);
  return () => {
    unsubscribeAuth();
    stopSnapshots();
  };
}

export async function markFirestoreNotificationsRead(notifications) {
  if (!auth || !db) throw new Error("Firebase is not initialized.");
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before updating notifications.");
  const unread = notifications.filter(item =>
    item.userId === user.uid && !item.isAnnouncement && !item.read);
  await Promise.all(unread.map(item => updateDoc(doc(db, "notifications", item.id), {
    read: true,
    updatedAt: serverTimestamp()
  })));
}

export async function createActivityNotification(type, resourceId, extra = {}) {
  if (!auth) throw new Error("Firebase Authentication is not initialized.");
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in again before sending an activity update.");
  const response = await fetch(
    `${PAYMENT_API_BASE_URL.replace(/\/+$/, "")}/api/notifications/create`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await user.getIdToken()}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ ...extra, type, resourceId })
    }
  );
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(result?.error?.message || `Notification delivery failed (${response.status}).`);
  }
  return result || { created: false };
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
  await createActivityNotification("CHAT_MESSAGE", conversation.conversationId, {
    messageId: message.id,
    senderName: cleanSenderName,
    preview
  });
}
