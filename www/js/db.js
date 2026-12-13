const DB_NAME = "RentgenTestDB";
const DB_VERSION = 1;
const STORE_ATTEMPTS = "attempts";
const STORE_SETTINGS = "settings";
const STORE_DRAFTS = "drafts";

const LS_PREFIX = "rentgentest_v1_";
const LS_ATTEMPTS_KEY = `${LS_PREFIX}attempts`;
const LS_SETTINGS_KEY = `${LS_PREFIX}settings`;
const LS_DRAFTS_KEY = `${LS_PREFIX}drafts`;

export const DEFAULT_SETTINGS = {
  theme: "system", // "system" | "light" | "dark"
  defaultMode: "practice", // "practice" | "exam"
  shuffleOptions: true,
  shuffleQuestions: true,
  hideInstallBanner: false,
  guestDismissedAuth: false,
  settingsVersion: 2,
};

let dbPromise = null;
let useFallback = false;

function readLS(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLS(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txToPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

export async function initDB() {
  if (useFallback) return null;
  if (dbPromise) return dbPromise;

  if (!("indexedDB" in window)) {
    useFallback = true;
    return null;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_ATTEMPTS)) {
          const store = db.createObjectStore(STORE_ATTEMPTS, { keyPath: "id" });
          store.createIndex("moduleId", "moduleId", { unique: false });
          store.createIndex("finishedAt", "finishedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
          db.createObjectStore(STORE_SETTINGS, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS, { keyPath: "moduleId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        useFallback = true;
        resolve(null);
      };
      req.onblocked = () => {
        useFallback = true;
        resolve(null);
      };
    } catch {
      useFallback = true;
      resolve(null);
    }
  });

  return dbPromise;
}

function sortAttemptsNewest(list) {
  return [...list].sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
}

export async function getAllAttempts() {
  const db = await initDB();
  if (!db) {
    return sortAttemptsNewest(readLS(LS_ATTEMPTS_KEY, []));
  }
  const tx = db.transaction(STORE_ATTEMPTS, "readonly");
  const list = await requestToPromise(tx.objectStore(STORE_ATTEMPTS).getAll());
  return sortAttemptsNewest(list || []);
}

export async function getAttemptsByModule(moduleId) {
  const all = await getAllAttempts();
  return all.filter((a) => a.moduleId === moduleId);
}

export async function saveAttempt(attempt) {
  const all = await getAllAttempts();
  const sameModuleCount = all.filter(
    (a) => a.moduleId === attempt.moduleId && Boolean(a.isMistakeSession) === Boolean(attempt.isMistakeSession)
  ).length;

  const record = {
    ...attempt,
    id:
      attempt.id ||
      `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    attemptNumber: attempt.attemptNumber || sameModuleCount + 1,
    finishedAt: attempt.finishedAt || Date.now(),
  };

  const db = await initDB();
  if (!db) {
    const next = sortAttemptsNewest([record, ...all.filter((a) => a.id !== record.id)]);
    writeLS(LS_ATTEMPTS_KEY, next);
    return record;
  }

  const tx = db.transaction(STORE_ATTEMPTS, "readwrite");
  tx.objectStore(STORE_ATTEMPTS).put(record);
  await txToPromise(tx);
  return record;
}

export async function upsertAttemptsBatch(records) {
  if (!Array.isArray(records) || records.length === 0) return;
  const all = await getAllAttempts();
  const byId = new Map(all.map((a) => [a.id, a]));
  for (const r of records) {
    if (r && r.id) {
      byId.set(r.id, r);
    }
  }
  const merged = sortAttemptsNewest(Array.from(byId.values()));

  const db = await initDB();
  if (!db) {
    writeLS(LS_ATTEMPTS_KEY, merged);
    return;
  }

  const tx = db.transaction(STORE_ATTEMPTS, "readwrite");
  const store = tx.objectStore(STORE_ATTEMPTS);
  for (const r of records) {
    if (r && r.id) {
      store.put(r);
    }
  }
  await txToPromise(tx);
}

export async function deleteAttempt(id) {
  const db = await initDB();
  if (!db) {
    const next = readLS(LS_ATTEMPTS_KEY, []).filter((a) => a.id !== id);
    writeLS(LS_ATTEMPTS_KEY, next);
    return;
  }
  const tx = db.transaction(STORE_ATTEMPTS, "readwrite");
  tx.objectStore(STORE_ATTEMPTS).delete(id);
  await txToPromise(tx);
}

export async function clearAllAttempts() {
  const db = await initDB();
  if (!db) {
    writeLS(LS_ATTEMPTS_KEY, []);
    writeLS(LS_DRAFTS_KEY, {});
    return;
  }
  const tx = db.transaction([STORE_ATTEMPTS, STORE_DRAFTS], "readwrite");
  tx.objectStore(STORE_ATTEMPTS).clear();
  tx.objectStore(STORE_DRAFTS).clear();
  await txToPromise(tx);
}

export async function getSettings() {
  const db = await initDB();
  let stored = null;
  if (!db) {
    stored = readLS(LS_SETTINGS_KEY, null);
  } else {
    const tx = db.transaction(STORE_SETTINGS, "readonly");
    const entry = await requestToPromise(tx.objectStore(STORE_SETTINGS).get("app"));
    stored = entry?.value || null;
  }

  if (!stored) {
    return { ...DEFAULT_SETTINGS };
  }

  // Upgrade earlier settings (v1) so shuffleQuestions defaults to ON
  if (!stored.settingsVersion || stored.settingsVersion < 2) {
    const upgraded = {
      ...DEFAULT_SETTINGS,
      ...stored,
      shuffleQuestions: true,
      settingsVersion: 2,
    };
    await saveSettings(upgraded);
    return upgraded;
  }

  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  const db = await initDB();
  if (!db) {
    writeLS(LS_SETTINGS_KEY, next);
    return next;
  }
  const tx = db.transaction(STORE_SETTINGS, "readwrite");
  tx.objectStore(STORE_SETTINGS).put({ key: "app", value: next });
  await txToPromise(tx);
  return next;
}

export async function getAllDrafts() {
  const db = await initDB();
  if (!db) {
    return Object.values(readLS(LS_DRAFTS_KEY, {}));
  }
  const tx = db.transaction(STORE_DRAFTS, "readonly");
  const list = await requestToPromise(tx.objectStore(STORE_DRAFTS).getAll());
  return list || [];
}

export async function getDraft(moduleId) {
  const db = await initDB();
  if (!db) {
    const map = readLS(LS_DRAFTS_KEY, {});
    return map[String(moduleId)] || null;
  }
  const tx = db.transaction(STORE_DRAFTS, "readonly");
  const draft = await requestToPromise(tx.objectStore(STORE_DRAFTS).get(moduleId));
  return draft || null;
}

export async function saveDraft(draft) {
  const payload = { ...draft, updatedAt: Date.now() };
  const db = await initDB();
  if (!db) {
    const map = readLS(LS_DRAFTS_KEY, {});
    map[String(draft.moduleId)] = payload;
    writeLS(LS_DRAFTS_KEY, map);
    return payload;
  }
  const tx = db.transaction(STORE_DRAFTS, "readwrite");
  tx.objectStore(STORE_DRAFTS).put(payload);
  await txToPromise(tx);
  return payload;
}

export async function clearDraft(moduleId) {
  const db = await initDB();
  if (!db) {
    const map = readLS(LS_DRAFTS_KEY, {});
    delete map[String(moduleId)];
    writeLS(LS_DRAFTS_KEY, map);
    return;
  }
  const tx = db.transaction(STORE_DRAFTS, "readwrite");
  tx.objectStore(STORE_DRAFTS).delete(moduleId);
  await txToPromise(tx);
}

export async function exportBackup() {
  const [attempts, settings, drafts] = await Promise.all([
    getAllAttempts(),
    getSettings(),
    getAllDrafts(),
  ]);
  return JSON.stringify(
    {
      app: "RentgenTest",
      version: 1,
      exportedAt: new Date().toISOString(),
      attempts,
      settings,
      drafts,
    },
    null,
    2
  );
}

export async function importBackup(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || parsed.app !== "RentgenTest" || !Array.isArray(parsed.attempts)) {
    throw new Error("Noto'g'ri zaxira fayl formati");
  }

  const existing = await getAllAttempts();
  const byId = new Map(existing.map((a) => [a.id, a]));
  let added = 0;
  for (const att of parsed.attempts) {
    if (att && att.id && !byId.has(att.id)) {
      byId.set(att.id, att);
      added += 1;
    }
  }

  const mergedAttempts = sortAttemptsNewest(Array.from(byId.values()));
  const db = await initDB();
  if (!db) {
    writeLS(LS_ATTEMPTS_KEY, mergedAttempts);
    if (parsed.settings) {
      await saveSettings(parsed.settings);
    }
    return { total: mergedAttempts.length, added };
  }

  const tx = db.transaction(STORE_ATTEMPTS, "readwrite");
  const store = tx.objectStore(STORE_ATTEMPTS);
  for (const att of mergedAttempts) {
    store.put(att);
  }
  await txToPromise(tx);

  if (parsed.settings) {
    await saveSettings(parsed.settings);
  }

  return { total: mergedAttempts.length, added };
}
