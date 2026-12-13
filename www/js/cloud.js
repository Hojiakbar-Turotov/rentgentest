import { getEffectiveFirebaseConfig, isValidConfig } from "./firebase-config.js";

const FIREBASE_SDK_VERSION = "11.6.0";
const APP_CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`;
const AUTH_CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`;
const FIRESTORE_CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-firestore.js`;

let sdk = null;
let app = null;
let auth = null;
let db = null;
let authUnsub = null;

async function loadFirebaseSDK() {
  if (sdk) return sdk;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(APP_CDN),
    import(AUTH_CDN),
    import(FIRESTORE_CDN),
  ]);
  sdk = { appMod, authMod, fsMod };
  return sdk;
}

function mapAuthUser(fbUser) {
  if (!fbUser) return null;
  return {
    uid: fbUser.uid,
    displayName: fbUser.displayName || "Foydalanuvchi",
    email: fbUser.email || "",
    photoURL: fbUser.photoURL || "",
  };
}

export async function initCloud(onAuthChange) {
  const cfg = getEffectiveFirebaseConfig();
  if (!isValidConfig(cfg)) {
    return { configured: false, ready: false, error: null };
  }

  try {
    const { appMod, authMod, fsMod } = await loadFirebaseSDK();

    if (authUnsub) {
      authUnsub();
      authUnsub = null;
    }

    const existing = appMod.getApps().find((a) => a.name === "rentgentest-beta");
    app = existing || appMod.initializeApp(cfg, "rentgentest-beta");
    auth = authMod.getAuth(app);
    db = fsMod.getFirestore(app);

    try {
      await authMod.getRedirectResult(auth);
    } catch (redirectErr) {
      console.warn("Redirect sign-in note:", redirectErr);
    }

    authUnsub = authMod.onAuthStateChanged(auth, (fbUser) => {
      onAuthChange(mapAuthUser(fbUser));
    });

    return { configured: true, ready: true, error: null };
  } catch (err) {
    return {
      configured: true,
      ready: false,
      error: err?.message || "Firebase bilan ulanishda xatolik",
    };
  }
}

export async function signInWithGoogle() {
  if (!auth || !sdk) {
    throw new Error("Firebase hali sozlanmagan.");
  }
  const { authMod } = sdk;
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  try {
    const cred = await authMod.signInWithPopup(auth, provider);
    return mapAuthUser(cred.user);
  } catch (err) {
    const code = err?.code || "";
    if (
      code === "auth/popup-blocked" ||
      code === "auth/operation-not-supported-in-this-environment"
    ) {
      await authMod.signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  }
}

export async function signOutGoogle() {
  if (!auth || !sdk) return;
  await sdk.authMod.signOut(auth);
}

export async function upsertUserProfile(user, summary) {
  if (!db || !sdk || !user?.uid) return;
  const { fsMod } = sdk;
  const userRef = fsMod.doc(db, "users", user.uid);
  await fsMod.setDoc(
    userRef,
    {
      uid: user.uid,
      displayName: user.displayName,
      email: user.email,
      photoURL: user.photoURL,
      provider: "google",
      lastLoginAt: Date.now(),
      updatedAt: Date.now(),
      summary: summary || {},
    },
    { merge: true }
  );
}

export async function pushSingleAttempt(user, attempt, summary) {
  if (!db || !sdk || !user?.uid || !attempt?.id) return null;
  const { fsMod } = sdk;
  const now = Date.now();
  const payload = {
    ...attempt,
    uid: user.uid,
    syncedAt: now,
  };
  const attRef = fsMod.doc(db, "users", user.uid, "attempts", attempt.id);
  await fsMod.setDoc(attRef, payload, { merge: true });
  await upsertUserProfile(user, summary);
  return payload;
}

export async function syncAttemptsWithCloud(user, localAttempts, buildSummaryFn) {
  if (!db || !sdk || !user?.uid) {
    throw new Error("Sinxronlash uchun Google hisobiga kiring.");
  }
  const { fsMod } = sdk;
  const attemptsCol = fsMod.collection(db, "users", user.uid, "attempts");
  const snap = await fsMod.getDocs(attemptsCol);

  const cloudById = new Map();
  snap.forEach((docSnap) => {
    const data = docSnap.data();
    if (data && data.id) {
      cloudById.set(data.id, data);
    }
  });

  const localById = new Map((localAttempts || []).map((a) => [a.id, a]));
  const now = Date.now();
  const toSaveLocally = [];
  let uploadedCount = 0;

  // 1. Download cloud attempts missing locally (or mark local ones synced)
  for (const [id, cloudAtt] of cloudById.entries()) {
    const localAtt = localById.get(id);
    if (!localAtt) {
      toSaveLocally.push({ ...cloudAtt, syncedAt: cloudAtt.syncedAt || now });
    } else if (!localAtt.syncedAt) {
      toSaveLocally.push({ ...localAtt, syncedAt: cloudAtt.syncedAt || now });
    }
  }

  // 2. Upload local attempts missing in cloud
  for (const localAtt of localAttempts || []) {
    if (!cloudById.has(localAtt.id)) {
      const payload = { ...localAtt, uid: user.uid, syncedAt: now };
      const attRef = fsMod.doc(db, "users", user.uid, "attempts", localAtt.id);
      await fsMod.setDoc(attRef, payload, { merge: true });
      toSaveLocally.push(payload);
      uploadedCount += 1;
    }
  }

  // Recompute summary across merged attempts
  const mergedMap = new Map(localAttempts.map((a) => [a.id, a]));
  for (const item of toSaveLocally) {
    mergedMap.set(item.id, item);
  }
  const mergedList = Array.from(mergedMap.values());
  const summary = typeof buildSummaryFn === "function" ? buildSummaryFn(mergedList) : {};

  await upsertUserProfile(user, summary);

  return {
    toSaveLocally,
    downloadedCount: Array.from(cloudById.keys()).filter((id) => !localById.has(id)).length,
    uploadedCount,
    syncedAt: now,
  };
}
