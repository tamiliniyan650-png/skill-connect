export const firebaseConfig = {
  apiKey: "AIzaSyBRCQid3S5Gl4MEZuvFwSkth5caSDM9_Ok",
  authDomain: "skill-connect-91b26.firebaseapp.com",
  projectId: "skill-connect-91b26",
  messagingSenderId: "268298814240",
  appId: "1:268298814240:web:32dc9e40336021afc68d45"
};
export const firebaseEnabled = !firebaseConfig.apiKey.startsWith("YOUR");

let app, auth, db;
if (firebaseEnabled) {
  const [{ initializeApp }, { getAuth }, { getFirestore }] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js")
  ]);
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

export { app, auth, db };
