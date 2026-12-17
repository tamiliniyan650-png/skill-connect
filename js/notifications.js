import { read, write, getSession } from "./app.js";
import { auth, db } from "./firebase-config.js";
import {
  collection, doc, limit, onSnapshot, orderBy, query, serverTimestamp,
  updateDoc, where
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

export function notificationItems() {
  const session=getSession();
  return read("skillconnect_notifications").filter(n=>!n.userId||n.userId===session?.uid||n.userId==="all").sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));
}
export function unreadCount(){ return notificationItems().filter(n=>!n.read).length; }
export function markAllRead(){
  const items=read("skillconnect_notifications");
  const session=getSession();
  items.forEach(n=>{ if(n.userId===session?.uid||n.userId==="all") n.read=true; });
  write("skillconnect_notifications",items);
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
        where("userId", "==", uid),
        orderBy("createdAt", "desc"),
        limit(100)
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
