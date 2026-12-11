// dreem Clock – the hub's attendance module. Same Firebase project, sign-in and account folders as dreem Chat.
// Public Firebase client config (safe to ship in app code).
export const firebaseConfig = {
  apiKey: "AIzaSyBbDCCtopsVcbiOBXsGkjCJ2Amwq5j5wJY",
  authDomain: "dreem-chat.firebaseapp.com",
  projectId: "dreem-chat",
  storageBucket: "dreem-chat.firebasestorage.app",
  messagingSenderId: "996759068285",
  appId: "1:996759068285:web:c03398a15182718ee4db14"
};
export const STAFF_EMAIL_DOMAIN = "staff.dreem-chat.app";
// Account (customer) this build signs in to. Later: chosen by business code or link at sign-in.
export const ORG_ID = "dreem";
export const VERSION = "v5 (block and activity first)";
