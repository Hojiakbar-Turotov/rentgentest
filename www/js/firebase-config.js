// Firebase loyihangiz konfiguratsiyasini shu yerga qo'ying.
// Qayerdan olish kerakligi haqida FIREBASE_SETUP.md fayliga qarang.
export const FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.appspot.com",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
};

const RUNTIME_CFG_KEY = "rentgentest_beta_firebase_cfg";

export function parseFirebaseConfigInput(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) {
    throw new Error("Konfiguratsiya matni bo'sh.");
  }

  let parsed = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Allow pasting JS object snippet like { apiKey: "...", ... } from Firebase Console
    const cleaned = trimmed
      .replace(/^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*/, "")
      .replace(/;\s*$/, "");
    const jsonLike = cleaned
      .replace(/(['"])?([a-zA-Z0-9_]+)\1\s*:/g, '"$2":')
      .replace(/'([^']*)'/g, '"$1"')
      .replace(/,\s*}/g, "}");
    parsed = JSON.parse(jsonLike);
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !parsed.apiKey ||
    !parsed.authDomain ||
    !parsed.projectId ||
    !parsed.appId
  ) {
    throw new Error(
      "apiKey, authDomain, projectId va appId maydonlari bo'lishi shart."
    );
  }

  return {
    apiKey: String(parsed.apiKey).trim(),
    authDomain: String(parsed.authDomain).trim(),
    projectId: String(parsed.projectId).trim(),
    storageBucket: String(parsed.storageBucket || "").trim(),
    messagingSenderId: String(parsed.messagingSenderId || "").trim(),
    appId: String(parsed.appId).trim(),
  };
}

export function getRuntimeFirebaseConfig() {
  try {
    const raw = window.localStorage.getItem(RUNTIME_CFG_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function saveRuntimeFirebaseConfig(cfg) {
  window.localStorage.setItem(RUNTIME_CFG_KEY, JSON.stringify(cfg));
}

export function clearRuntimeFirebaseConfig() {
  window.localStorage.removeItem(RUNTIME_CFG_KEY);
}

export function getEffectiveFirebaseConfig() {
  return getRuntimeFirebaseConfig() || FIREBASE_CONFIG;
}

export function isValidConfig(cfg) {
  if (!cfg || typeof cfg !== "object") return false;
  const required = ["apiKey", "authDomain", "projectId", "appId"];
  return required.every((k) => {
    const val = String(cfg[k] || "").trim();
    return val.length > 0 && !val.startsWith("YOUR_");
  });
}

export function isFirebaseConfigured() {
  return isValidConfig(getEffectiveFirebaseConfig());
}
