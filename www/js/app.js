import { MODULES, QUESTIONS, QUESTION_MAP } from "../data/questions.js";
import {
  clearAllAttempts,
  clearDraft,
  deleteAttempt,
  exportBackup,
  getAllAttempts,
  getAllDrafts,
  getSettings,
  importBackup,
  initDB,
  saveAttempt,
  saveDraft,
  saveSettings,
  upsertAttemptsBatch,
} from "./db.js";
import {
  initCloud,
  pushSingleAttempt,
  signInWithGoogle,
  signOutGoogle,
  syncAttemptsWithCloud,
} from "./cloud.js";
import {
  clearRuntimeFirebaseConfig,
  getRuntimeFirebaseConfig,
  isFirebaseConfigured,
  parseFirebaseConfigInput,
  saveRuntimeFirebaseConfig,
} from "./firebase-config.js";
import {
  MAX_TOTAL_POINTS,
  POINTS_PER_CORRECT,
  computeMistakeQuestionIds,
  computeModuleStats,
  computeOverallStats,
  evaluateAttempt,
  gradeForPercentage,
} from "./scoring.js";

const LETTERS = ["A", "B", "C", "D"];
const ANDROID_APK_URL =
  "https://github.com/Hojiakbar-Turotov/rentgentest/releases/latest/download/RentgenTest-android.apk";
const IOS_IPA_URL =
  "https://github.com/Hojiakbar-Turotov/rentgentest/releases/latest/download/RentgenTest-ios-unsigned.ipa";
const RELEASES_URL =
  "https://github.com/Hojiakbar-Turotov/rentgentest/releases/latest";

const state = {
  ready: false,
  tab: "modules", // "modules" | "mistakes" | "history" | "stats"
  view: "tabs", // "tabs" | "quiz" | "results"
  attempts: [],
  draftsMap: new Map(),
  settings: null,

  // Home filters
  searchQuery: "",
  moduleFilter: "all", // "all" | "unsolved" | "solved" | "excellent"

  // History filter
  historyModuleFilter: "all",

  // Results review filter
  resultsFilter: "all", // "all" | "wrong" | "correct"
  currentAttempt: null,
  resultsReturnTo: "modules", // "modules" | "history" | "mistakes"

  // Launch bottom sheet
  sheetModuleId: null,
  sheetMode: "practice",
  sheetShuffleOptions: true,
  sheetShuffleQuestions: true,

  // Install / offline guide sheet
  installGuideTab: null, // "offline" | "ios" | null
  deferredInstallPrompt: null,
  swReady: false,

  // Cloud Auth & Sync (Beta)
  user: null,
  firebaseConfigured: false,
  syncStatus: "idle", // "idle" | "syncing" | "synced" | "offline" | "error"
  lastSyncedAt: null,
  showAuthModal: false,
  showFirebaseSetupModal: false,
  firebaseConfigDraft: "",
  authBusy: false,
  authError: "",

  // Active quiz session
  quiz: null,

  // Confirm modal & toast
  confirmDialog: null,
  toastMessage: "",
};

let timerHandle = null;
let toastHandle = null;

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

const UZ_MONTHS = [
  "yan",
  "fev",
  "mar",
  "apr",
  "may",
  "iyun",
  "iyul",
  "avg",
  "sen",
  "okt",
  "noy",
  "dek",
];

function formatDateTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.getDate();
  const month = UZ_MONTHS[d.getMonth()] || "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${day}-${month}, ${hh}:${mm}`;
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.setAttribute("data-theme", theme);
  } else {
    root.removeAttribute("data-theme");
  }
}

function showToast(msg) {
  state.toastMessage = msg;
  if (toastHandle) clearTimeout(toastHandle);
  render();
  toastHandle = setTimeout(() => {
    state.toastMessage = "";
    render();
  }, 2600);
}

function stopQuizTimer() {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

function startQuizTimer() {
  stopQuizTimer();
  timerHandle = setInterval(() => {
    if (state.view !== "quiz" || !state.quiz) return;
    state.quiz.elapsedSeconds = Math.floor((Date.now() - state.quiz.startedAt) / 1000) + (state.quiz.elapsedOffset || 0);
    const el = document.getElementById("quiz-timer");
    if (el) {
      el.textContent = formatDuration(state.quiz.elapsedSeconds);
    }
  }, 1000);
}

async function persistCurrentDraft() {
  if (!state.quiz || state.quiz.isMistakeSession) return;
  const qz = state.quiz;
  const answersObj = {};
  for (const [k, v] of qz.answers.entries()) {
    answersObj[String(k)] = v;
  }
  const draft = {
    moduleId: qz.moduleId,
    mode: qz.mode,
    currentIndex: qz.currentIndex,
    elapsedOffset: qz.elapsedSeconds || 0,
    items: qz.items.map((it) => ({
      questionId: it.questionId,
      optionOrder: it.optionOrder,
    })),
    answers: answersObj,
  };
  await saveDraft(draft);
  state.draftsMap.set(qz.moduleId, draft);
}

function buildQuizItems(questionList, shuffleQuestions, shuffleOptions) {
  const ordered = shuffleQuestions ? shuffleArray(questionList) : [...questionList];
  return ordered.map((q) => {
    const indices = q.options.map((_, i) => i);
    const optionOrder = shuffleOptions ? shuffleArray(indices) : indices;
    return {
      questionId: q.id,
      questionObj: q,
      optionOrder,
    };
  });
}

function startModuleQuiz(moduleId, options) {
  const mod = MODULES.find((m) => m.id === moduleId);
  if (!mod) return;
  const modQuestions = QUESTIONS.filter((q) => q.moduleId === moduleId);
  const items = buildQuizItems(
    modQuestions,
    options.shuffleQuestions,
    options.shuffleOptions
  );

  state.quiz = {
    moduleId,
    title: `${mod.number}-modul: ${mod.title}`,
    shortTitle: `${mod.number}-modul`,
    mode: options.mode,
    isMistakeSession: false,
    items,
    answers: new Map(),
    currentIndex: 0,
    startedAt: Date.now(),
    elapsedOffset: 0,
    elapsedSeconds: 0,
  };
  state.sheetModuleId = null;
  state.view = "quiz";
  startQuizTimer();
  persistCurrentDraft();
  render();
  scrollActivePillIntoView();
}

function resumeModuleDraft(moduleId) {
  const draft = state.draftsMap.get(moduleId);
  const mod = MODULES.find((m) => m.id === moduleId);
  if (!draft || !mod) return;

  const items = draft.items
    .map((entry) => {
      const qObj = QUESTION_MAP.get(entry.questionId);
      if (!qObj) return null;
      return {
        questionId: entry.questionId,
        questionObj: qObj,
        optionOrder: entry.optionOrder,
      };
    })
    .filter(Boolean);

  const answers = new Map();
  if (draft.answers) {
    for (const [k, v] of Object.entries(draft.answers)) {
      answers.set(Number(k), v);
    }
  }

  state.quiz = {
    moduleId,
    title: `${mod.number}-modul: ${mod.title}`,
    shortTitle: `${mod.number}-modul`,
    mode: draft.mode || "practice",
    isMistakeSession: false,
    items,
    answers,
    currentIndex: Math.min(draft.currentIndex || 0, Math.max(0, items.length - 1)),
    startedAt: Date.now(),
    elapsedOffset: draft.elapsedOffset || 0,
    elapsedSeconds: draft.elapsedOffset || 0,
  };
  state.sheetModuleId = null;
  state.view = "quiz";
  startQuizTimer();
  render();
  scrollActivePillIntoView();
}

function startMistakesQuiz(mistakeIds) {
  if (!mistakeIds.length) return;
  const slice = mistakeIds.slice(0, 24);
  const qs = slice.map((id) => QUESTION_MAP.get(id)).filter(Boolean);
  const items = buildQuizItems(
    qs,
    Boolean(state.settings?.shuffleQuestions),
    Boolean(state.settings?.shuffleOptions)
  );

  state.quiz = {
    moduleId: 0,
    title: "Xato javoblar ustida ishlash",
    shortTitle: "Xatolar mashqi",
    mode: "practice",
    isMistakeSession: true,
    items,
    answers: new Map(),
    currentIndex: 0,
    startedAt: Date.now(),
    elapsedOffset: 0,
    elapsedSeconds: 0,
  };
  state.view = "quiz";
  startQuizTimer();
  render();
  scrollActivePillIntoView();
}

async function finishQuiz() {
  if (!state.quiz) return;
  const qz = state.quiz;
  stopQuizTimer();

  const durationSeconds =
    Math.floor((Date.now() - qz.startedAt) / 1000) + (qz.elapsedOffset || 0);
  const evaluation = evaluateAttempt(qz.items, qz.answers);

  const saved = await saveAttempt({
    moduleId: qz.moduleId,
    moduleTitle: qz.title,
    mode: qz.mode,
    isMistakeSession: qz.isMistakeSession,
    durationSeconds,
    ...evaluation,
  });

  if (!qz.isMistakeSession) {
    await clearDraft(qz.moduleId);
    state.draftsMap.delete(qz.moduleId);
  }

  state.attempts = await getAllAttempts();
  state.currentAttempt = saved;
  state.resultsFilter = "all";
  state.resultsReturnTo = qz.isMistakeSession ? "mistakes" : "modules";
  state.quiz = null;
  state.view = "results";
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });

  if (state.user && state.firebaseConfigured) {
    syncOneAttemptToCloud(saved);
  }
}

function requestFinishQuiz() {
  if (!state.quiz) return;
  const total = state.quiz.items.length;
  const answered = state.quiz.answers.size;
  const remaining = total - answered;

  if (remaining > 0) {
    state.confirmDialog = {
      title: "Testni yakunlaysizmi?",
      body: `Hali ${remaining} ta savolga javob berilmagan. Javobsiz savollar 0 ball sifatida hisoblanadi.`,
      confirmText: "Ha, yakunlash",
      confirmTone: "primary",
      onConfirm: () => {
        state.confirmDialog = null;
        finishQuiz();
      },
    };
    render();
    return;
  }

  finishQuiz();
}

function exitQuiz() {
  if (!state.quiz) {
    state.view = "tabs";
    render();
    return;
  }
  stopQuizTimer();
  if (!state.quiz.isMistakeSession) {
    persistCurrentDraft();
    showToast("Jarayon saqlandi. Keyinroq davom ettirishingiz mumkin.");
  }
  state.quiz = null;
  state.view = "tabs";
  render();
}

function scrollActivePillIntoView() {
  requestAnimationFrame(() => {
    const active = document.querySelector(".q-pill.current");
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  });
}

/* ---------------- Icons (inline crisp SVG) ---------------- */
const ICONS = {
  grid: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  history: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>`,
  chart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  x: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
};

const GOOGLE_G_SVG = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.52 12.27c0-.82-.07-1.64-.22-2.43H12v4.61h6.46a5.52 5.52 0 0 1-2.39 3.62v3.01h3.87c2.26-2.08 3.58-5.15 3.58-8.81z"/><path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.95-2.92l-3.87-3.01c-1.08.72-2.46 1.15-4.08 1.15-3.13 0-5.79-2.11-6.74-4.96H1.26v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.26 14.26A7.2 7.2 0 0 1 4.88 12c0-.79.14-1.55.38-2.26V6.64H1.26a12 12 0 0 0 0 10.72l4-3.1z"/><path fill="#EA4335" d="M12 4.78c1.76 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.26 6.64l4 3.1C6.21 6.89 8.87 4.78 12 4.78z"/></svg>`;

function buildCloudSummary(attemptsList) {
  const ov = computeOverallStats(MODULES, attemptsList);
  return {
    totalBestPoints: ov.totalBestPoints,
    maxTotalPoints: ov.maxTotalPoints,
    completedModules: ov.completedModules,
    totalAttempts: ov.totalAttempts,
    avgPercentage: ov.avgPercentage,
  };
}

async function runCloudSync(showFeedback = false) {
  if (!state.user || !state.firebaseConfigured) return;
  if (!navigator.onLine) {
    state.syncStatus = "offline";
    render();
    return;
  }

  state.syncStatus = "syncing";
  render();
  try {
    const res = await syncAttemptsWithCloud(state.user, state.attempts, buildCloudSummary);
    if (res.toSaveLocally.length > 0) {
      await upsertAttemptsBatch(res.toSaveLocally);
      state.attempts = await getAllAttempts();
    }
    state.syncStatus = "synced";
    state.lastSyncedAt = res.syncedAt;
    if (showFeedback) {
      showToast(
        `Sinxronlandi: +${res.downloadedCount} yuklandi, ${res.uploadedCount} bulutga saqlandi.`
      );
    } else {
      render();
    }
  } catch (err) {
    state.syncStatus = "error";
    if (showFeedback) {
      showToast(err?.message || "Bulut bilan sinxronlashda xatolik");
    } else {
      render();
    }
  }
}

async function syncOneAttemptToCloud(attempt) {
  if (!state.user || !state.firebaseConfigured || !navigator.onLine) {
    state.syncStatus = navigator.onLine ? state.syncStatus : "offline";
    return;
  }
  try {
    const synced = await pushSingleAttempt(
      state.user,
      attempt,
      buildCloudSummary(state.attempts)
    );
    if (synced) {
      await upsertAttemptsBatch([synced]);
      state.attempts = await getAllAttempts();
      if (state.currentAttempt?.id === synced.id) {
        state.currentAttempt = synced;
      }
      state.syncStatus = "synced";
      state.lastSyncedAt = synced.syncedAt;
      render();
    }
  } catch {
    state.syncStatus = "error";
  }
}

async function setupCloudConnection() {
  state.firebaseConfigured = isFirebaseConfigured();
  if (!state.firebaseConfigured) {
    state.user = null;
    state.syncStatus = "idle";
    return;
  }

  const res = await initCloud((user) => {
    const prevUid = state.user?.uid || null;
    state.user = user;
    if (user) {
      state.showAuthModal = false;
      state.authError = "";
      if (prevUid !== user.uid) {
        runCloudSync(false);
      }
    } else {
      state.syncStatus = "idle";
    }
    render();
  });

  if (res.error) {
    state.authError = res.error;
  }
}

/* ---------------- Views ---------------- */

function renderAvatar(user, large = false) {
  const initial = esc((user?.displayName || user?.email || "U").trim().charAt(0).toUpperCase());
  const cls = large ? "user-avatar user-avatar-lg" : "user-avatar";
  if (user?.photoURL) {
    return `<img src="${esc(user.photoURL)}" alt="${esc(user.displayName)}" class="${cls}" referrerpolicy="no-referrer" />`;
  }
  return `<span class="${cls}">${initial}</span>`;
}

function renderHeaderAuthControl() {
  if (state.user) {
    const firstName = (state.user.displayName || "Profil").split(" ")[0];
    return `
      <button type="button" class="header-user-btn" id="btn-header-account">
        ${renderAvatar(state.user, false)}
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${esc(firstName)}</span>
      </button>
    `;
  }
  return `
    <button type="button" class="header-user-btn guest" id="btn-header-account">
      <span>Google kirish</span>
    </button>
  `;
}

function renderHeader(title, subtitle, rightHtml = "") {
  const showBeta = title.startsWith("RentgenTest");
  const titleHtml = showBeta
    ? `${esc(title)} <span class="beta-tag">BETA</span>`
    : esc(title);
  const rightContent = rightHtml || renderHeaderAuthControl();

  return `
    <header class="top-header">
      <div class="brand-row">
        <img src="./assets/icon.svg" alt="RentgenTest Beta" class="brand-icon" />
        <div style="min-width: 0;">
          <h1 class="brand-title">${titleHtml}</h1>
          <p class="brand-subtitle">${esc(subtitle)}</p>
        </div>
      </div>
      ${rightContent}
    </header>
  `;
}

function isInstalledApp() {
  if (typeof window === "undefined") return false;
  const standaloneMedia =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = window.navigator?.standalone === true;
  const capacitorNative = Boolean(window.Capacitor?.isNativePlatform?.());
  return standaloneMedia || iosStandalone || capacitorNative;
}

function renderInstallBanner() {
  if (isInstalledApp() || state.settings?.hideInstallBanner) return "";
  return `
    <section class="install-banner" aria-label="Oflayn ilovani yuklab olish">
      <div class="install-banner-top">
        <div style="min-width: 0; flex: 1;">
          <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px; flex-wrap: wrap;">
            <span class="badge badge-primary">Oflayn rejim</span>
            <span class="badge badge-muted">Android &amp; iPhone</span>
          </div>
          <div style="font-weight: 800; font-size: 0.96rem;">Oflayn ishlash uchun ilovani o'rnating</div>
          <div style="font-size: 0.8rem; color: var(--text-muted); margin-top: 2px;">
            Internetsiz test yechish uchun <strong>.apk</strong> / <strong>.ipa</strong> faylini yuklab oling yoki bosh ekranga qo'shing.
          </div>
        </div>
        <button type="button" class="install-close" id="btn-dismiss-banner" aria-label="Yopish">✕</button>
      </div>
      <div class="install-actions">
        <a href="${ANDROID_APK_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
          Android (.apk)
        </a>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-open-ios-guide">
          iPhone (.ipa)
        </button>
        <button type="button" class="btn btn-outline btn-sm" id="btn-install-offline">
          Oflayn o'rnatish
        </button>
      </div>
    </section>
  `;
}

function renderModulesTab() {
  const overall = computeOverallStats(MODULES, state.attempts);
  const query = state.searchQuery.trim().toLowerCase();

  const filteredModules = MODULES.filter((mod) => {
    const stats = computeModuleStats(mod.id, state.attempts);
    if (state.moduleFilter === "unsolved" && stats.attemptCount > 0) return false;
    if (state.moduleFilter === "solved" && stats.attemptCount === 0) return false;
    if (state.moduleFilter === "excellent" && stats.bestPercentage < 86) return false;

    if (query) {
      const hay = `${mod.number}-modul ${mod.title} ${mod.subtitle}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const filters = [
    ["all", `Barchasi (${MODULES.length})`],
    ["unsolved", "Yechilmagan"],
    ["solved", "Yechilgan"],
    ["excellent", "A'lo (86%+)"],
  ];

  const moduleCardsHtml = filteredModules.length
    ? filteredModules
        .map((mod) => {
          const stats = computeModuleStats(mod.id, state.attempts);
          const hasDraft = state.draftsMap.has(mod.id);
          const bestPct = stats.bestPercentage;
          const grade = stats.attemptCount > 0 ? gradeForPercentage(bestPct) : null;

          let statusBadge = `<span class="badge badge-muted">Yechilmagan</span>`;
          if (hasDraft) {
            statusBadge = `<span class="badge badge-warning">Davom etmoqda</span>`;
          } else if (grade) {
            statusBadge = `<span class="badge badge-${grade.tone}">${stats.bestPoints}/${mod.maxPoints} ball</span>`;
          }

          const footerLeft =
            stats.attemptCount > 0
              ? `Eng yaxshi: <strong>${bestPct}%</strong> (${grade.label}) • ${stats.attemptCount} urinish`
              : `${mod.startQuestion}–${mod.endQuestion}-savollar • ${mod.questionCount} savol`;

          return `
            <button type="button" class="module-card" data-open-module="${mod.id}">
              <div class="module-head">
                <div class="module-badge-wrap">
                  <div class="module-num">${mod.number}</div>
                  <div>
                    <h2 class="module-title">${mod.number}-modul. ${esc(mod.title)}</h2>
                    <p class="module-sub">${mod.questionCount} savol • Maks. ${mod.maxPoints} ball</p>
                  </div>
                </div>
                ${statusBadge}
              </div>
              <div class="progress-track">
                <div class="progress-fill ${grade ? grade.tone : ""}" style="width: ${bestPct}%"></div>
              </div>
              <div class="module-foot">
                <span>${footerLeft}</span>
                <span style="color: var(--primary); font-weight: 700;">Boshlash →</span>
              </div>
            </button>
          `;
        })
        .join("")
    : `<div class="empty-state">
        <strong>Mos modul topilmadi</strong>
        <span>Qidiruv so'zini yoki filtrni o'zgartirib ko'ring.</span>
      </div>`;

  return `
    ${renderHeader(
      "RentgenTest",
      "18 ta modul • 24 savol • Bulutli Beta"
    )}
    <main class="page-content">
      <section class="hero-card">
        <div class="hero-top">
          <div>
            <div class="hero-label">Umumiy eng yaxshi natija</div>
            <div class="hero-score">${overall.totalBestPoints} <span>/ ${overall.maxTotalPoints} ball</span></div>
          </div>
          <div class="hero-pill">${overall.overallProgressPct}% bajarildi</div>
        </div>
        <div class="hero-bar-wrap">
          <div class="hero-bar-fill" style="width: ${overall.overallProgressPct}%"></div>
        </div>
        <div class="hero-metrics">
          <div class="hero-metric">
            <div class="hero-metric-val">${overall.completedModules}/18</div>
            <div class="hero-metric-lbl">Modullar</div>
          </div>
          <div class="hero-metric">
            <div class="hero-metric-val">${overall.totalAttempts}</div>
            <div class="hero-metric-lbl">Urinishlar</div>
          </div>
          <div class="hero-metric">
            <div class="hero-metric-val">${overall.avgPercentage}%</div>
            <div class="hero-metric-lbl">O'rtacha ball</div>
          </div>
        </div>
      </section>

      ${renderInstallBanner()}

      <div class="search-box">
        ${ICONS.search}
        <input
          type="search"
          id="module-search"
          class="search-input"
          placeholder="Modul nomi yoki raqami bo'yicha qidirish..."
          value="${esc(state.searchQuery)}"
        />
      </div>

      <div class="chips-row">
        ${filters
          .map(
            ([id, label]) => `
            <button type="button" class="chip ${state.moduleFilter === id ? "active" : ""}" data-mod-filter="${id}">
              ${esc(label)}
            </button>`
          )
          .join("")}
      </div>

      <section class="module-list">
        ${moduleCardsHtml}
      </section>
    </main>
  `;
}

function renderMistakesTab() {
  const mistakeIds = computeMistakeQuestionIds(state.attempts);
  const mistakeQuestions = mistakeIds.map((id) => QUESTION_MAP.get(id)).filter(Boolean);

  return `
    ${renderHeader(
      "Xato javoblar",
      "Oxirgi urinishlarda xato qilingan savollar bazasi",
      `<span class="badge ${mistakeQuestions.length ? "badge-danger" : "badge-success"}">${mistakeQuestions.length} ta</span>`
    )}
    <main class="page-content">
      ${
        mistakeQuestions.length === 0
          ? `<div class="empty-state">
              <div style="font-size: 2rem;">✓</div>
              <strong>Hozircha faol xatolar yo'q</strong>
              <span>Test yechganingizda xato qilingan savollar shu yerda jamlanadi va ularni alohida qayta yechishingiz mumkin.</span>
            </div>`
          : `
            <div class="card" style="display: flex; flex-direction: column; gap: 12px;">
              <div>
                <div style="font-weight: 800; font-size: 1rem;">${mistakeQuestions.length} ta savolni mustahkamlash kerak</div>
                <div style="font-size: 0.84rem; color: var(--text-muted); margin-top: 3px;">
                  Savolga to'g'ri javob berganingizda u avtomatik ravishda xatolar ro'yxatidan chiqariladi.
                </div>
              </div>
              <button type="button" class="btn btn-primary btn-block" id="btn-start-mistakes">
                Xatolarni qayta yechish (${Math.min(24, mistakeQuestions.length)} ta savol)
              </button>
            </div>

            <div class="module-list">
              ${mistakeQuestions
                .map((q) => {
                  const correctText = q.options[q.correctIndex];
                  return `
                    <div class="review-card">
                      <div class="question-meta">
                        <span class="badge badge-muted">${q.moduleId}-modul • #${q.id}</span>
                        <span class="badge badge-danger">Xato qilingan</span>
                      </div>
                      <div style="font-weight: 700; font-size: 0.94rem;">${esc(q.question)}</div>
                      <div class="review-opt correct">
                        <span class="option-letter" style="background: var(--success); color: #fff;">${LETTERS[q.correctIndex]}</span>
                        <span>${esc(correctText)}</span>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          `
      }
    </main>
  `;
}

function renderHistoryTab() {
  const filter = state.historyModuleFilter;
  const filtered = state.attempts.filter((a) => {
    if (filter === "all") return true;
    if (filter === "mistakes") return Boolean(a.isMistakeSession);
    return !a.isMistakeSession && String(a.moduleId) === String(filter);
  });

  const optionsHtml = [
    `<option value="all" ${filter === "all" ? "selected" : ""}>Barcha modullar (${state.attempts.length})</option>`,
    `<option value="mistakes" ${filter === "mistakes" ? "selected" : ""}>Xatolar mashqi</option>`,
    ...MODULES.map(
      (m) =>
        `<option value="${m.id}" ${String(filter) === String(m.id) ? "selected" : ""}>${m.number}-modul. ${esc(
          m.title
        )}</option>`
    ),
  ].join("");

  return `
    ${renderHeader(
      "Urinishlar tarixi",
      "Barcha yechilgan testlar va natijalar doimiy saqlanadi",
      `<span class="badge badge-primary">${state.attempts.length} urinish</span>`
    )}
    <main class="page-content">
      <select id="history-filter" class="select-field">${optionsHtml}</select>

      ${
        filtered.length === 0
          ? `<div class="empty-state">
              <strong>Urinishlar topilmadi</strong>
              <span>Tanlangan filtr bo'yicha hali test yechilmagan.</span>
            </div>`
          : `<div class="module-list">
              ${filtered
                .map((att) => {
                  const grade = att.grade || gradeForPercentage(att.percentage);
                  const modeLabel = att.mode === "exam" ? "Imtihon" : "Mashq";
                  return `
                    <button type="button" class="history-item" data-open-attempt="${esc(att.id)}">
                      <div style="min-width: 0; flex: 1;">
                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 4px;">
                          <span class="badge badge-muted">${att.attemptNumber || 1}-urinish</span>
                          <span class="badge badge-primary">${modeLabel}</span>
                          ${
                            att.syncedAt
                              ? `<span class="badge badge-success">Bulutda</span>`
                              : `<span class="badge badge-muted">Lokal</span>`
                          }
                          <span style="font-size: 0.74rem; color: var(--text-soft);">${esc(
                            formatDateTime(att.finishedAt)
                          )}</span>
                        </div>
                        <div style="font-weight: 700; font-size: 0.93rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                          ${esc(att.moduleTitle || `${att.moduleId}-modul`)}
                        </div>
                        <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 2px;">
                          To'g'ri: ${att.correctCount}/${att.totalQuestions} • Vaqt: ${formatDuration(
                    att.durationSeconds
                  )}
                        </div>
                      </div>
                      <div style="text-align: right; flex-shrink: 0;">
                        <div style="font-weight: 800; font-size: 1rem;">${att.points}/${att.maxPoints}</div>
                        <span class="badge badge-${grade.tone}">${att.percentage}% • ${grade.value}</span>
                      </div>
                    </button>
                  `;
                })
                .join("")}
            </div>`
      }
    </main>
  `;
}

function renderProfileCard() {
  if (state.user) {
    let syncBadge = `<span class="badge badge-muted">Kutilmoqda</span>`;
    if (state.syncStatus === "syncing") {
      syncBadge = `<span class="badge badge-info">Sinxronlanmoqda...</span>`;
    } else if (state.syncStatus === "synced") {
      syncBadge = `<span class="badge badge-success">Bulut bilan sinxronlangan</span>`;
    } else if (state.syncStatus === "offline") {
      syncBadge = `<span class="badge badge-warning">Oflayn (keyin saqlanadi)</span>`;
    } else if (state.syncStatus === "error") {
      syncBadge = `<span class="badge badge-danger">Sinxronlash xatosi</span>`;
    }

    const syncedCount = state.attempts.filter((a) => Boolean(a.syncedAt)).length;
    return `
      <section class="profile-card">
        <div style="display: flex; align-items: center; gap: 12px;">
          ${renderAvatar(state.user, true)}
          <div style="min-width: 0; flex: 1;">
            <div style="font-weight: 800; font-size: 1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${esc(state.user.displayName)}
            </div>
            <div style="font-size: 0.8rem; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${esc(state.user.email)}
            </div>
            <div style="margin-top: 5px; display: flex; gap: 6px; flex-wrap: wrap;">
              ${syncBadge}
              <span class="badge badge-muted">${syncedCount}/${state.attempts.length} bulutda</span>
            </div>
          </div>
        </div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-sync-now" ${
            state.syncStatus === "syncing" ? "disabled" : ""
          }>
            Hozir sinxronlash
          </button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-signout-google">
            Hisobdan chiqish
          </button>
        </div>
      </section>
    `;
  }

  return `
    <section class="profile-card">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
        <div style="font-weight: 800; font-size: 0.98rem;">Google hisob va Firebase bulut</div>
        <span class="badge ${state.firebaseConfigured ? "badge-success" : "badge-warning"}">
          ${state.firebaseConfigured ? "Firebase ulangan" : "Sozlash kerak"}
        </span>
      </div>
      <div style="font-size: 0.82rem; color: var(--text-muted);">
        Google orqali kirsangiz, ismingiz, pochtangiz va barcha test natijalaringiz Firebase bulutida saqlanadi.
      </div>
      <button type="button" class="google-btn" id="btn-open-auth-from-stats">
        ${GOOGLE_G_SVG}
        <span>Google orqali kirish / ro'yxatdan o'tish</span>
      </button>
      <button type="button" class="btn btn-outline btn-sm btn-block" id="btn-open-fb-setup">
        ${state.firebaseConfigured ? "Firebase konfiguratsiyasini ko'rish / almashtirish" : "Firebase konfiguratsiyasini ulash"}
      </button>
    </section>
  `;
}

function renderStatsTab() {
  const overall = computeOverallStats(MODULES, state.attempts);
  const s = state.settings;

  return `
    ${renderHeader("Statistika va Profil", "Bulutli sinxronlash, natijalar va sozlamalar")}
    <main class="page-content">
      ${renderProfileCard()}

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-lbl">Umumiy ball</div>
          <div class="kpi-val">${overall.totalBestPoints} <span style="font-size: 0.8rem; color: var(--text-muted);">/ ${MAX_TOTAL_POINTS}</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-lbl">O'rtacha natija</div>
          <div class="kpi-val">${overall.avgPercentage}%</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-lbl">Jami urinishlar</div>
          <div class="kpi-val">${overall.totalAttempts}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-lbl">Tugallangan modul</div>
          <div class="kpi-val">${overall.completedModules} / 18</div>
        </div>
      </div>

      <section class="card" style="display: flex; flex-direction: column; gap: 9px;">
        <div style="font-weight: 800; font-size: 0.96rem; margin-bottom: 2px;">Modullar bo'yicha eng yaxshi ballar</div>
        ${MODULES.map((m) => {
          const st = computeModuleStats(m.id, state.attempts);
          const grade = st.attemptCount > 0 ? gradeForPercentage(st.bestPercentage) : null;
          return `
            <div class="bar-row">
              <span class="bar-label">${m.number}-modul</span>
              <div class="bar-track">
                <div class="progress-fill ${grade ? grade.tone : ""}" style="width: ${st.bestPercentage}%"></div>
              </div>
              <span class="bar-val">${st.bestPoints}/${m.maxPoints}</span>
            </div>
          `;
        }).join("")}
      </section>

      <section class="card">
        <div style="font-weight: 800; font-size: 0.96rem; margin-bottom: 6px;">Ball tizimi qoidalari</div>
        <div style="font-size: 0.84rem; color: var(--text-muted); display: flex; flex-direction: column; gap: 4px;">
          <div>• Har bir to'g'ri javob: <strong>+${POINTS_PER_CORRECT} ball</strong> (xato va javobsiz: 0 ball)</div>
          <div>• Har bir modul: <strong>24 savol</strong> = maksimal <strong>120 ball</strong></div>
          <div>• Baholash: <strong>86%+</strong> A'lo (5), <strong>71–85%</strong> Yaxshi (4), <strong>56–70%</strong> Qoniqarli (3)</div>
          <div>• Qayta yechish: <strong>cheklanmagan</strong>, barcha urinishlar saqlanadi</div>
        </div>
      </section>

      <section class="card">
        <div style="font-weight: 800; font-size: 0.96rem; margin-bottom: 8px;">Ilova sozlamalari</div>
        <div class="switch-row">
          <div>
            <div style="font-weight: 600; font-size: 0.9rem;">Mavzu (Tema)</div>
            <div style="font-size: 0.76rem; color: var(--text-muted);">Yorug', qorong'i yoki tizim bo'yicha</div>
          </div>
          <select id="setting-theme" class="select-field" style="width: auto; padding: 7px 10px;">
            <option value="system" ${s.theme === "system" ? "selected" : ""}>Avto</option>
            <option value="light" ${s.theme === "light" ? "selected" : ""}>Yorug'</option>
            <option value="dark" ${s.theme === "dark" ? "selected" : ""}>Qorong'i</option>
          </select>
        </div>

        <div class="switch-row">
          <div>
            <div style="font-weight: 600; font-size: 0.9rem;">Standart rejim</div>
            <div style="font-size: 0.76rem; color: var(--text-muted);">Mashq darhol javob ko'rsatadi</div>
          </div>
          <select id="setting-mode" class="select-field" style="width: auto; padding: 7px 10px;">
            <option value="practice" ${s.defaultMode === "practice" ? "selected" : ""}>Mashq</option>
            <option value="exam" ${s.defaultMode === "exam" ? "selected" : ""}>Imtihon</option>
          </select>
        </div>

        <div class="switch-row">
          <div>
            <div style="font-weight: 600; font-size: 0.9rem;">Variantlarni aralashtirish</div>
            <div style="font-size: 0.76rem; color: var(--text-muted);">A/B/C/D tartibi har safar o'zgaradi</div>
          </div>
          <button type="button" class="toggle ${s.shuffleOptions ? "on" : ""}" id="toggle-shuffle-opts" aria-label="Variantlarni aralashtirish"></button>
        </div>

        <div class="switch-row">
          <div>
            <div style="font-weight: 600; font-size: 0.9rem;">Savollarni aralashtirish</div>
            <div style="font-size: 0.76rem; color: var(--text-muted);">Modul savollari tasodifiy tartibda chiqadi</div>
          </div>
          <button type="button" class="toggle ${s.shuffleQuestions ? "on" : ""}" id="toggle-shuffle-qs" aria-label="Savollarni aralashtirish"></button>
        </div>
      </section>

      <section class="card" style="display: flex; flex-direction: column; gap: 10px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div style="font-weight: 800; font-size: 0.96rem;">Mobil ilova (.apk / .ipa) va Oflayn</div>
          <span class="badge ${state.swReady ? "badge-success" : "badge-muted"}">
            ${state.swReady ? "Oflayn tayyor" : "Keshlanmoqda"}
          </span>
        </div>
        <div style="font-size: 0.82rem; color: var(--text-muted);">
          Ilovani internetsiz ishlatish uchun telefon xotirasiga o'rnating yoki Android/iPhone o'rnatish faylini yuklab oling:
        </div>
        <div class="install-actions">
          <a href="${ANDROID_APK_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
            Android (.apk)
          </a>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-stats-ios-guide">
            iPhone (.ipa)
          </button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-stats-offline">
            Oflayn qo'llanma
          </button>
        </div>
        <a href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer" style="font-size: 0.78rem; color: var(--primary); font-weight: 600; text-decoration: none;">
          Barcha GitHub Releases fayllarini ko'rish →
        </a>
      </section>

      <section class="card" style="display: flex; flex-direction: column; gap: 10px;">
        <div style="font-weight: 800; font-size: 0.96rem;">Ma'lumotlarni zaxiralash</div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-export-backup">Zaxira yuklash</button>
          <label class="btn btn-outline btn-sm" style="margin: 0; text-align: center;">
            Tiklash (JSON)
            <input type="file" id="input-import-backup" accept="application/json,.json" hidden />
          </label>
        </div>
        <button type="button" class="btn btn-danger btn-sm btn-block" id="btn-clear-history">
          Barcha natijalarni tozalash
        </button>
      </section>
    </main>
  `;
}

function renderQuizView() {
  const qz = state.quiz;
  const item = qz.items[qz.currentIndex];
  const q = item.questionObj;
  const selectedOriginal = qz.answers.has(q.id) ? qz.answers.get(q.id) : null;
  const isAnswered = selectedOriginal !== null;
  const isPracticeLocked = qz.mode === "practice" && isAnswered;

  // Live points in practice mode
  let livePoints = 0;
  for (const it of qz.items) {
    const sel = qz.answers.get(it.questionId);
    if (typeof sel === "number" && sel === it.questionObj.correctIndex) {
      livePoints += POINTS_PER_CORRECT;
    }
  }

  const pillsHtml = qz.items
    .map((it, idx) => {
      const sel = qz.answers.has(it.questionId) ? qz.answers.get(it.questionId) : null;
      const answered = sel !== null;
      let cls = "q-pill";
      if (idx === qz.currentIndex) cls += " current";
      if (answered) {
        if (qz.mode === "practice") {
          cls += sel === it.questionObj.correctIndex ? " correct" : " wrong";
        } else {
          cls += " answered";
        }
      }
      return `<button type="button" class="${cls}" data-jump-q="${idx}">${idx + 1}</button>`;
    })
    .join("");

  const optionsHtml = item.optionOrder
    .map((origIdx, displayIdx) => {
      const letter = LETTERS[displayIdx];
      const optText = q.options[origIdx];
      let cls = "option-btn";
      let icon = "";

      if (isPracticeLocked) {
        if (origIdx === q.correctIndex) {
          cls += " correct";
          icon = `<span style="color: var(--success); display: flex; width: 20px;">${ICONS.check}</span>`;
        } else if (origIdx === selectedOriginal) {
          cls += " wrong";
          icon = `<span style="color: var(--danger); display: flex; width: 20px;">${ICONS.x}</span>`;
        }
      } else if (origIdx === selectedOriginal) {
        cls += " selected";
      }

      return `
        <button
          type="button"
          class="${cls}"
          data-select-opt="${origIdx}"
          ${isPracticeLocked ? "disabled" : ""}
        >
          <span class="option-letter">${letter}</span>
          <span class="option-text">${esc(optText)}</span>
          ${icon}
        </button>
      `;
    })
    .join("");

  let feedbackHtml = "";
  if (isPracticeLocked) {
    const isCorrect = selectedOriginal === q.correctIndex;
    const correctDisplayPos = item.optionOrder.indexOf(q.correctIndex);
    const correctLetter = LETTERS[correctDisplayPos >= 0 ? correctDisplayPos : 0];
    feedbackHtml = isCorrect
      ? `<div class="feedback-banner correct">
          <span style="width: 20px; flex-shrink: 0;">${ICONS.check}</span>
          <div>To'g'ri javob! +${POINTS_PER_CORRECT} ball qo'shildi.</div>
        </div>`
      : `<div class="feedback-banner wrong">
          <span style="width: 20px; flex-shrink: 0;">${ICONS.x}</span>
          <div>Xato javob! To'g'ri javob: <strong>${correctLetter}) ${esc(
          q.options[q.correctIndex]
        )}</strong></div>
        </div>`;
  }

  const isLast = qz.currentIndex === qz.items.length - 1;

  return `
    <div class="quiz-topbar">
      <div class="quiz-top-row">
        <button type="button" class="icon-btn" id="btn-exit-quiz" aria-label="Chiqish">
          ${ICONS.back}
        </button>
        <div class="quiz-title-wrap">
          <div class="quiz-mod-label">${esc(qz.shortTitle)} • ${
    qz.mode === "practice" ? "Mashq" : "Imtihon"
  }</div>
          <div class="quiz-meta-row">
            <span>${qz.answers.size}/${qz.items.length} javob</span>
            <span>•</span>
            <span id="quiz-timer">${formatDuration(qz.elapsedSeconds)}</span>
            ${
              qz.mode === "practice"
                ? `<span>•</span><strong style="color: var(--primary);">+${livePoints} ball</strong>`
                : ""
            }
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-finish-top">Yakunlash</button>
      </div>
      <div class="quiz-pills">${pillsHtml}</div>
    </div>

    <main class="page-content no-tabbar">
      <div class="question-card">
        <div class="question-meta">
          <span class="badge badge-muted">${qz.currentIndex + 1}-savol / ${qz.items.length} • Manba #${
    q.id
  }</span>
          <span class="badge badge-primary">+${POINTS_PER_CORRECT} ball</span>
        </div>
        <h2 class="question-text">${esc(q.question)}</h2>
        ${q.sourceNote ? `<div class="source-note">${esc(q.sourceNote)}</div>` : ""}
      </div>

      <div class="options-list">
        ${optionsHtml}
      </div>

      ${feedbackHtml}
    </main>

    <div class="quiz-bottombar">
      <button type="button" class="btn btn-secondary" style="flex: 1;" id="btn-prev-q" ${
        qz.currentIndex === 0 ? "disabled" : ""
      }>
        ← Oldingi
      </button>
      ${
        isLast
          ? `<button type="button" class="btn btn-primary" style="flex: 1.4;" id="btn-finish-bottom">
              Testni yakunlash
            </button>`
          : `<button type="button" class="btn btn-primary" style="flex: 1.4;" id="btn-next-q">
              Keyingi →
            </button>`
      }
    </div>
  `;
}

function renderResultsView() {
  const att = state.currentAttempt;
  if (!att) return "";

  const grade = att.grade || gradeForPercentage(att.percentage);
  const pct = att.percentage || 0;
  const r = 54;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const ringColor =
    grade.tone === "success"
      ? "var(--success)"
      : grade.tone === "info"
      ? "var(--info)"
      : grade.tone === "warning"
      ? "var(--warning)"
      : "var(--danger)";

  const reviewItems = att.items.filter((item) => {
    if (state.resultsFilter === "wrong") return !item.isCorrect;
    if (state.resultsFilter === "correct") return item.isCorrect;
    return true;
  });

  const wrongOrEmptyCount = att.wrongCount + att.unansweredCount;

  return `
    ${renderHeader(
      "Test natijasi",
      `${att.attemptNumber || 1}-urinish • ${formatDateTime(att.finishedAt)}`,
      `<button type="button" class="btn btn-secondary btn-sm" id="btn-results-back">Orqaga</button>`
    )}
    <main class="page-content no-tabbar">
      <section class="result-hero">
        <div class="ring-wrap">
          <svg class="ring-svg" viewBox="0 0 132 132">
            <circle cx="66" cy="66" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="11" />
            <circle
              cx="66"
              cy="66"
              r="${r}"
              fill="none"
              stroke="${ringColor}"
              stroke-width="11"
              stroke-linecap="round"
              stroke-dasharray="${circ.toFixed(2)}"
              stroke-dashoffset="${offset.toFixed(2)}"
            />
          </svg>
          <div class="ring-center">
            <div class="ring-pct">${pct}%</div>
            <div class="ring-pts">${att.points}/${att.maxPoints} ball</div>
          </div>
        </div>

        <div>
          <div style="font-weight: 800; font-size: 1.05rem;">${esc(att.moduleTitle)}</div>
          <div style="margin-top: 6px; display: flex; justify-content: center; gap: 8px; flex-wrap: wrap;">
            <span class="badge badge-${grade.tone}">Baho: ${grade.value} (${grade.label})</span>
            <span class="badge badge-muted">${att.mode === "exam" ? "Imtihon" : "Mashq"} • ${formatDuration(
    att.durationSeconds
  )}</span>
          </div>
        </div>

        <div class="stats-grid-4">
          <div class="stat-tile">
            <div class="stat-tile-val" style="color: var(--success);">${att.correctCount}</div>
            <div class="stat-tile-lbl">To'g'ri</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-val" style="color: var(--danger);">${att.wrongCount}</div>
            <div class="stat-tile-lbl">Xato</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-val">${att.unansweredCount}</div>
            <div class="stat-tile-lbl">Javobsiz</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-val" style="color: var(--primary);">+${att.points}</div>
            <div class="stat-tile-lbl">Ball</div>
          </div>
        </div>

        <div style="width: 100%; display: grid; grid-template-columns: ${
          !att.isMistakeSession ? "1fr 1fr" : "1fr"
        }; gap: 10px;">
          ${
            !att.isMistakeSession
              ? `<button type="button" class="btn btn-primary" id="btn-retake-module">
                  ${ICONS.refresh} Qayta yechish
                </button>`
              : ""
          }
          <button type="button" class="btn btn-secondary" id="btn-results-home">
            Modullarga qaytish
          </button>
        </div>
      </section>

      <div class="chips-row">
        <button type="button" class="chip ${state.resultsFilter === "all" ? "active" : ""}" data-res-filter="all">
          Barchasi (${att.totalQuestions})
        </button>
        <button type="button" class="chip ${state.resultsFilter === "wrong" ? "active" : ""}" data-res-filter="wrong">
          Xato va javobsiz (${wrongOrEmptyCount})
        </button>
        <button type="button" class="chip ${state.resultsFilter === "correct" ? "active" : ""}" data-res-filter="correct">
          To'g'ri (${att.correctCount})
        </button>
      </div>

      <section class="module-list">
        ${
          reviewItems.length === 0
            ? `<div class="empty-state"><strong>Bu toifada savol yo'q</strong></div>`
            : reviewItems
                .map((item, idx) => {
                  const q = QUESTION_MAP.get(item.questionId);
                  if (!q) return "";
                  const order = item.optionOrder || q.options.map((_, i) => i);
                  const statusBadge = item.isCorrect
                    ? `<span class="badge badge-success">To'g'ri • +${item.earnedPoints} ball</span>`
                    : item.isAnswered
                    ? `<span class="badge badge-danger">Xato • 0 ball</span>`
                    : `<span class="badge badge-muted">Javobsiz • 0 ball</span>`;

                  return `
                    <div class="review-card">
                      <div class="question-meta">
                        <span class="badge badge-muted">#${q.id} (${idx + 1})</span>
                        ${statusBadge}
                      </div>
                      <div style="font-weight: 700; font-size: 0.94rem;">${esc(q.question)}</div>
                      <div style="display: flex; flex-direction: column; gap: 6px;">
                        ${order
                          .map((origIdx, dispIdx) => {
                            const isTrue = origIdx === item.correctOriginalIndex;
                            const isUser = origIdx === item.selectedOriginalIndex;
                            let cls = "review-opt";
                            if (isTrue) cls += " correct";
                            else if (isUser && !isTrue) cls += " wrong";

                            return `
                              <div class="${cls}">
                                <span class="option-letter" style="${
                                  isTrue
                                    ? "background: var(--success); color: #fff;"
                                    : isUser
                                    ? "background: var(--danger); color: #fff;"
                                    : ""
                                }">${LETTERS[dispIdx]}</span>
                                <span style="flex: 1;">${esc(q.options[origIdx])}</span>
                                ${
                                  isTrue
                                    ? `<span style="font-size: 0.72rem; color: var(--success); font-weight: 700;">To'g'ri</span>`
                                    : isUser
                                    ? `<span style="font-size: 0.72rem; color: var(--danger); font-weight: 700;">Sizniki</span>`
                                    : ""
                                }
                              </div>
                            `;
                          })
                          .join("")}
                      </div>
                    </div>
                  `;
                })
                .join("")
        }
      </section>
    </main>
  `;
}

function renderInstallGuideSheet() {
  if (!state.installGuideTab) return "";
  const isIos = state.installGuideTab === "ios";
  return `
    <div class="sheet-backdrop" id="install-sheet-backdrop">
      <div class="sheet-panel" role="dialog" aria-modal="true">
        <div class="sheet-handle"></div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <h2 class="sheet-title">${isIos ? "iPhone (.ipa) va Oflayn o'rnatish" : "Oflayn ilova sifatida o'rnatish"}</h2>
          <button type="button" class="install-close" id="btn-close-install-sheet" aria-label="Yopish">✕</button>
        </div>

        <div class="chips-row">
          <button type="button" class="chip ${!isIos ? "active" : ""}" data-guide-tab="offline">Bosh ekranga qo'shish (Eng oson)</button>
          <button type="button" class="chip ${isIos ? "active" : ""}" data-guide-tab="ios">iPhone (.ipa) &amp; Android (.apk)</button>
        </div>

        ${
          isIos
            ? `<div style="display: flex; flex-direction: column; gap: 10px; font-size: 0.86rem;">
                <div class="step-card">
                  <strong>1-usul (Tavsiya etiladi — 100% oflayn):</strong>
                  <div style="color: var(--text-muted); margin-top: 3px;">
                    iPhone da <strong>Safari</strong> orqali ushbu sahifani oching → pastki paneldagi <strong>Ulashish (Share)</strong> tugmasini bosing → <strong>"Bosh ekranga qo'shish" (Add to Home Screen)</strong> ni tanlang. Imzosiz cheklovlarsiz darhol oflayn ishlaydi!
                  </div>
                </div>
                <div class="step-card">
                  <strong>2-usul — .ipa / .apk fayllarini yuklab olish:</strong>
                  <div style="color: var(--text-muted); margin-top: 3px;">
                    <strong>.ipa</strong> fayli imzolanmagan bo'lib, iPhone ga o'rnatish uchun kompyuter orqali <em>AltStore</em> yoki <em>Sideloadly</em> dasturi kerak bo'ladi. Android da esa <strong>.apk</strong> to'g'ridan-to'g'ri o'rnatiladi.
                  </div>
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                  <a href="${ANDROID_APK_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">Android .apk</a>
                  <a href="${IOS_IPA_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">iPhone .ipa</a>
                </div>
              </div>`
            : `<div style="display: flex; flex-direction: column; gap: 10px; font-size: 0.86rem;">
                <div class="step-card">
                  <strong>Android (Chrome):</strong>
                  <div style="color: var(--text-muted); margin-top: 3px;">
                    Yuqori o'ng burchakdagi <strong>⋮ Menyu</strong> → <strong>"Ilovani o'rnatish"</strong> (yoki "Bosh ekranga qo'shish") tugmasini bosing, yoki quyidan tayyor <strong>.apk</strong> faylni yuklab oling.
                  </div>
                </div>
                <div class="step-card">
                  <strong>iPhone / iPad (Safari):</strong>
                  <div style="color: var(--text-muted); margin-top: 3px;">
                    Pastki <strong>Ulashish (□↑)</strong> tugmasini bosib <strong>"Bosh ekranga qo'shish"</strong> ni tanlang. Barcha 432 ta savol va natijalar internetsiz ishlaydi.
                  </div>
                </div>
                <a href="${ANDROID_APK_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-block btn-sm">
                  Android (.apk) faylini yuklab olish
                </a>
              </div>`
        }
      </div>
    </div>
  `;
}

function renderAuthModal() {
  if (!state.showAuthModal) return "";
  return `
    <div class="sheet-backdrop" id="auth-sheet-backdrop">
      <div class="sheet-panel" role="dialog" aria-modal="true">
        <div class="sheet-handle"></div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div>
            <span class="badge badge-primary">RentgenTest Beta</span>
            <h2 class="sheet-title" style="margin-top: 6px;">Google orqali kirish</h2>
          </div>
          <button type="button" class="install-close" id="btn-close-auth-modal" aria-label="Yopish">✕</button>
        </div>

        <p style="margin: 0; font-size: 0.86rem; color: var(--text-muted);">
          Ismingiz, elektron pochtangiz va barcha test urinishlaringiz Firebase bulutida saqlanadi — Android, iPhone va kompyuterda natijalaringiz yo'qolmaydi.
        </p>

        ${
          !state.firebaseConfigured
            ? `<div class="step-card" style="border-color: var(--warning); background: var(--warning-soft); font-size: 0.82rem;">
                <strong>Firebase kalitlari hali kiritilmagan.</strong><br/>
                Google kirishni ishga tushirish uchun Firebase Console dan olingan konfiguratsiyani ulang yoki hozircha mehmon sifatida foydalaning.
              </div>`
            : ""
        }

        ${
          state.authError
            ? `<div class="feedback-banner wrong" style="font-size: 0.82rem;">${esc(state.authError)}</div>`
            : ""
        }

        <button
          type="button"
          class="google-btn"
          id="btn-google-signin"
          ${!state.firebaseConfigured || state.authBusy ? "disabled" : ""}
        >
          ${GOOGLE_G_SVG}
          <span>${state.authBusy ? "Kirilmoqda..." : "Google orqali kirish / ro'yxatdan o'tish"}</span>
        </button>

        ${
          !state.firebaseConfigured
            ? `<button type="button" class="btn btn-primary btn-sm btn-block" id="btn-auth-to-fb-setup">
                Firebase konfiguratsiyasini ulash
              </button>`
            : ""
        }

        <button type="button" class="btn btn-secondary btn-sm btn-block" id="btn-continue-guest">
          Mehmon sifatida davom etish
        </button>
      </div>
    </div>
  `;
}

function renderFirebaseSetupModal() {
  if (!state.showFirebaseSetupModal) return "";
  const hasRuntime = Boolean(getRuntimeFirebaseConfig());
  return `
    <div class="sheet-backdrop" id="fb-setup-backdrop">
      <div class="sheet-panel" role="dialog" aria-modal="true">
        <div class="sheet-handle"></div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <h2 class="sheet-title">Firebase konfiguratsiyasini ulash</h2>
          <button type="button" class="install-close" id="btn-close-fb-setup" aria-label="Yopish">✕</button>
        </div>
        <div style="font-size: 0.82rem; color: var(--text-muted);">
          Firebase Console → Project Settings → Web app dan olingan <code>firebaseConfig</code> obyektini shu yerga joylang (Authentication → Google va Firestore yoqilgan bo'lishi kerak):
        </div>
        <textarea
          id="fb-config-input"
          class="config-textarea"
          placeholder='{\n  "apiKey": "...",\n  "authDomain": "...firebaseapp.com",\n  "projectId": "...",\n  "storageBucket": "...",\n  "messagingSenderId": "...",\n  "appId": "..."\n}'
        >${esc(state.firebaseConfigDraft)}</textarea>
        <div style="display: grid; grid-template-columns: ${hasRuntime ? "1fr 1fr" : "1fr"}; gap: 8px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-save-fb-config">Saqlash va ulash</button>
          ${
            hasRuntime
              ? `<button type="button" class="btn btn-danger btn-sm" id="btn-reset-fb-config">Tozalash</button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderLaunchSheet() {
  if (!state.sheetModuleId) return "";
  const mod = MODULES.find((m) => m.id === state.sheetModuleId);
  if (!mod) return "";
  const stats = computeModuleStats(mod.id, state.attempts);
  const draft = state.draftsMap.get(mod.id);

  return `
    <div class="sheet-backdrop" id="sheet-backdrop">
      <div class="sheet-panel" role="dialog" aria-modal="true">
        <div class="sheet-handle"></div>
        <div>
          <span class="badge badge-primary">${mod.number}-modul • ${mod.questionCount} savol • ${mod.maxPoints} ball</span>
          <h2 class="sheet-title" style="margin-top: 8px;">${esc(mod.title)}</h2>
          <p style="margin: 4px 0 0; font-size: 0.83rem; color: var(--text-muted);">
            ${
              stats.attemptCount > 0
                ? `Eng yaxshi natija: <strong>${stats.bestPoints}/${mod.maxPoints} ball (${stats.bestPercentage}%)</strong> • Jami urinishlar: <strong>${stats.attemptCount}</strong> (cheklanmagan)`
                : "Bu modul hali yechilmagan. Qayta yechish urinishlari cheklanmagan."
            }
          </p>
        </div>

        <div class="mode-grid">
          <button type="button" class="mode-option ${state.sheetMode === "practice" ? "active" : ""}" data-sheet-mode="practice">
            <span class="mode-option-title">Mashq rejimi</span>
            <span class="mode-option-desc">Har bir javobdan so'ng to'g'ri yoki xatoligini darhol ko'rsatadi.</span>
          </button>
          <button type="button" class="mode-option ${state.sheetMode === "exam" ? "active" : ""}" data-sheet-mode="exam">
            <span class="mode-option-title">Imtihon rejimi</span>
            <span class="mode-option-desc">Barcha 24 savol tugagach umumiy ball va xatolarni ko'rsatadi.</span>
          </button>
        </div>

        <div>
          <div class="switch-row">
            <div>
              <div style="font-weight: 600; font-size: 0.9rem;">Variantlarni aralashtirish</div>
              <div style="font-size: 0.75rem; color: var(--text-muted);">Javoblarni yodlab olmaslik uchun</div>
            </div>
            <button type="button" class="toggle ${state.sheetShuffleOptions ? "on" : ""}" id="sheet-toggle-opts"></button>
          </div>
          <div class="switch-row">
            <div>
              <div style="font-weight: 600; font-size: 0.9rem;">Savollarni aralashtirish</div>
              <div style="font-size: 0.75rem; color: var(--text-muted);">24 ta savol tartibini o'zgartirish</div>
            </div>
            <button type="button" class="toggle ${state.sheetShuffleQuestions ? "on" : ""}" id="sheet-toggle-qs"></button>
          </div>
        </div>

        <div style="display: flex; flex-direction: column; gap: 9px;">
          ${
            draft
              ? `<button type="button" class="btn btn-primary btn-block" id="btn-resume-draft">
                  Oldingi jarayonni davom ettirish (${Object.keys(draft.answers || {}).length}/${mod.questionCount})
                </button>`
              : ""
          }
          <button type="button" class="btn ${draft ? "btn-secondary" : "btn-primary"} btn-block" id="btn-start-module">
            ${stats.attemptCount > 0 ? "Qayta yechish (yangi urinish)" : "Testni boshlash"}
          </button>
          ${
            stats.attemptCount > 0
              ? `<button type="button" class="btn btn-outline btn-sm btn-block" id="btn-sheet-history">
                  Ushbu modul urinishlarini ko'rish (${stats.attemptCount})
                </button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderTabBar(mistakeCount) {
  const items = [
    ["modules", "Modullar", ICONS.grid, 0],
    ["mistakes", "Xatolar", ICONS.alert, mistakeCount],
    ["history", "Tarix", ICONS.history, 0],
    ["stats", "Statistika", ICONS.chart, 0],
  ];

  return `
    <nav class="tabbar" aria-label="Asosiy menyu">
      ${items
        .map(
          ([id, label, icon, badge]) => `
          <button type="button" class="tab-btn ${state.tab === id ? "active" : ""}" data-tab="${id}">
            ${icon}
            <span>${label}</span>
            ${badge > 0 ? `<span class="tab-pill-count">${badge > 99 ? "99+" : badge}</span>` : ""}
          </button>
        `
        )
        .join("")}
    </nav>
  `;
}

function renderConfirmModal() {
  if (!state.confirmDialog) return "";
  const d = state.confirmDialog;
  return `
    <div class="modal-center" id="confirm-backdrop">
      <div class="confirm-box" role="alertdialog" aria-modal="true">
        <div style="font-weight: 800; font-size: 1.05rem;">${esc(d.title)}</div>
        <div style="font-size: 0.88rem; color: var(--text-muted);">${esc(d.body)}</div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 4px;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-confirm-cancel">Bekor qilish</button>
          <button type="button" class="btn btn-${d.confirmTone || "primary"} btn-sm" id="btn-confirm-ok">${esc(
    d.confirmText || "Tasdiqlash"
  )}</button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  if (!state.ready) {
    root.innerHTML = `<div class="empty-state" style="margin: 40px 16px;">Yuklanmoqda...</div>`;
    return;
  }

  let bodyHtml = "";
  const mistakeCount = computeMistakeQuestionIds(state.attempts).length;

  if (state.view === "quiz" && state.quiz) {
    bodyHtml = renderQuizView();
  } else if (state.view === "results" && state.currentAttempt) {
    bodyHtml = renderResultsView();
  } else {
    if (state.tab === "modules") bodyHtml = renderModulesTab();
    else if (state.tab === "mistakes") bodyHtml = renderMistakesTab();
    else if (state.tab === "history") bodyHtml = renderHistoryTab();
    else bodyHtml = renderStatsTab();

    bodyHtml += renderTabBar(mistakeCount);
  }

  bodyHtml += renderLaunchSheet();
  bodyHtml += renderInstallGuideSheet();
  bodyHtml += renderAuthModal();
  bodyHtml += renderFirebaseSetupModal();
  bodyHtml += renderConfirmModal();
  if (state.toastMessage) {
    bodyHtml += `<div class="toast">${esc(state.toastMessage)}</div>`;
  }

  root.innerHTML = bodyHtml;
  bindEvents();
}

/* ---------------- Event Binding ---------------- */

function bindEvents() {
  // Header account & Auth / Firebase setup modals
  document.getElementById("btn-header-account")?.addEventListener("click", () => {
    if (state.user) {
      state.tab = "stats";
      state.view = "tabs";
      render();
      window.scrollTo({ top: 0 });
    } else {
      state.authError = "";
      state.showAuthModal = true;
      render();
    }
  });
  document.getElementById("btn-open-auth-from-stats")?.addEventListener("click", () => {
    state.authError = "";
    state.showAuthModal = true;
    render();
  });
  document.getElementById("btn-close-auth-modal")?.addEventListener("click", async () => {
    state.showAuthModal = false;
    state.settings = await saveSettings({ guestDismissedAuth: true });
    render();
  });
  document.getElementById("btn-continue-guest")?.addEventListener("click", async () => {
    state.showAuthModal = false;
    state.settings = await saveSettings({ guestDismissedAuth: true });
    render();
  });
  document.getElementById("auth-sheet-backdrop")?.addEventListener("click", async (e) => {
    if (e.target.id === "auth-sheet-backdrop") {
      state.showAuthModal = false;
      state.settings = await saveSettings({ guestDismissedAuth: true });
      render();
    }
  });
  document.getElementById("btn-google-signin")?.addEventListener("click", async () => {
    state.authBusy = true;
    state.authError = "";
    render();
    try {
      await signInWithGoogle();
      state.showAuthModal = false;
      showToast("Google hisobingizga muvaffaqiyatli kirdingiz!");
    } catch (err) {
      state.authError = err?.message || "Google orqali kirishda xatolik yuz berdi.";
    } finally {
      state.authBusy = false;
      render();
    }
  });
  document.getElementById("btn-signout-google")?.addEventListener("click", async () => {
    await signOutGoogle();
    state.user = null;
    state.syncStatus = "idle";
    render();
    showToast("Hisobdan chiqdingiz.");
  });
  document.getElementById("btn-sync-now")?.addEventListener("click", () => {
    runCloudSync(true);
  });

  const openFbSetup = () => {
    const cur = getRuntimeFirebaseConfig();
    state.firebaseConfigDraft = cur ? JSON.stringify(cur, null, 2) : "";
    state.showAuthModal = false;
    state.showFirebaseSetupModal = true;
    render();
  };
  document.getElementById("btn-open-fb-setup")?.addEventListener("click", openFbSetup);
  document.getElementById("btn-auth-to-fb-setup")?.addEventListener("click", openFbSetup);
  document.getElementById("btn-close-fb-setup")?.addEventListener("click", () => {
    state.showFirebaseSetupModal = false;
    render();
  });
  document.getElementById("fb-setup-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "fb-setup-backdrop") {
      state.showFirebaseSetupModal = false;
      render();
    }
  });
  document.getElementById("fb-config-input")?.addEventListener("input", (e) => {
    state.firebaseConfigDraft = e.target.value;
  });
  document.getElementById("btn-save-fb-config")?.addEventListener("click", async () => {
    try {
      const cfg = parseFirebaseConfigInput(state.firebaseConfigDraft);
      saveRuntimeFirebaseConfig(cfg);
      state.showFirebaseSetupModal = false;
      await setupCloudConnection();
      state.showAuthModal = true;
      render();
      showToast("Firebase ulandi! Endi Google orqali kirishingiz mumkin.");
    } catch (err) {
      showToast(err?.message || "Konfiguratsiyani o'qishda xatolik.");
    }
  });
  document.getElementById("btn-reset-fb-config")?.addEventListener("click", async () => {
    clearRuntimeFirebaseConfig();
    state.firebaseConfigDraft = "";
    state.showFirebaseSetupModal = false;
    await setupCloudConnection();
    render();
    showToast("Lokal Firebase konfiguratsiyasi tozalandi.");
  });

  // Bottom tabs
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.getAttribute("data-tab");
      state.view = "tabs";
      render();
      window.scrollTo({ top: 0 });
    });
  });

  // Search modules
  const searchInput = document.getElementById("module-search");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      const pos = e.target.selectionStart;
      state.searchQuery = e.target.value;
      render();
      const nextInput = document.getElementById("module-search");
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    });
  }

  // Module filter chips
  document.querySelectorAll("[data-mod-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.moduleFilter = btn.getAttribute("data-mod-filter");
      render();
    });
  });

  // Open module launch sheet
  document.querySelectorAll("[data-open-module]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const modId = Number(btn.getAttribute("data-open-module"));
      state.sheetModuleId = modId;
      state.sheetMode = state.settings.defaultMode || "practice";
      state.sheetShuffleOptions = Boolean(state.settings.shuffleOptions);
      state.sheetShuffleQuestions = Boolean(state.settings.shuffleQuestions);
      render();
    });
  });

  // Install / APK / IPA banner & guide sheet
  document.getElementById("btn-dismiss-banner")?.addEventListener("click", async () => {
    state.settings = await saveSettings({ hideInstallBanner: true });
    render();
  });
  const triggerOfflineInstall = async () => {
    if (state.deferredInstallPrompt) {
      const promptEvent = state.deferredInstallPrompt;
      state.deferredInstallPrompt = null;
      promptEvent.prompt();
      try {
        await promptEvent.userChoice;
      } catch {
        // ignore user dismiss
      }
      render();
      return;
    }
    state.installGuideTab = "offline";
    render();
  };
  document.getElementById("btn-install-offline")?.addEventListener("click", triggerOfflineInstall);
  document.getElementById("btn-stats-offline")?.addEventListener("click", triggerOfflineInstall);
  document.getElementById("btn-open-ios-guide")?.addEventListener("click", () => {
    state.installGuideTab = "ios";
    render();
  });
  document.getElementById("btn-stats-ios-guide")?.addEventListener("click", () => {
    state.installGuideTab = "ios";
    render();
  });
  document.getElementById("btn-close-install-sheet")?.addEventListener("click", () => {
    state.installGuideTab = null;
    render();
  });
  document.getElementById("install-sheet-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "install-sheet-backdrop") {
      state.installGuideTab = null;
      render();
    }
  });
  document.querySelectorAll("[data-guide-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.installGuideTab = btn.getAttribute("data-guide-tab");
      render();
    });
  });

  // Launch sheet events
  const backdrop = document.getElementById("sheet-backdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        state.sheetModuleId = null;
        render();
      }
    });
  }
  document.querySelectorAll("[data-sheet-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.sheetMode = btn.getAttribute("data-sheet-mode");
      render();
    });
  });
  document.getElementById("sheet-toggle-opts")?.addEventListener("click", () => {
    state.sheetShuffleOptions = !state.sheetShuffleOptions;
    render();
  });
  document.getElementById("sheet-toggle-qs")?.addEventListener("click", () => {
    state.sheetShuffleQuestions = !state.sheetShuffleQuestions;
    render();
  });
  document.getElementById("btn-start-module")?.addEventListener("click", () => {
    startModuleQuiz(state.sheetModuleId, {
      mode: state.sheetMode,
      shuffleOptions: state.sheetShuffleOptions,
      shuffleQuestions: state.sheetShuffleQuestions,
    });
  });
  document.getElementById("btn-resume-draft")?.addEventListener("click", () => {
    resumeModuleDraft(state.sheetModuleId);
  });
  document.getElementById("btn-sheet-history")?.addEventListener("click", () => {
    state.historyModuleFilter = String(state.sheetModuleId);
    state.sheetModuleId = null;
    state.tab = "history";
    state.view = "tabs";
    render();
  });

  // Quiz events
  document.getElementById("btn-exit-quiz")?.addEventListener("click", exitQuiz);
  document.getElementById("btn-finish-top")?.addEventListener("click", requestFinishQuiz);
  document.getElementById("btn-finish-bottom")?.addEventListener("click", requestFinishQuiz);
  document.getElementById("btn-prev-q")?.addEventListener("click", () => {
    if (state.quiz && state.quiz.currentIndex > 0) {
      state.quiz.currentIndex -= 1;
      persistCurrentDraft();
      render();
      scrollActivePillIntoView();
    }
  });
  document.getElementById("btn-next-q")?.addEventListener("click", () => {
    if (state.quiz && state.quiz.currentIndex < state.quiz.items.length - 1) {
      state.quiz.currentIndex += 1;
      persistCurrentDraft();
      render();
      scrollActivePillIntoView();
    }
  });
  document.querySelectorAll("[data-jump-q]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.quiz) return;
      state.quiz.currentIndex = Number(btn.getAttribute("data-jump-q"));
      persistCurrentDraft();
      render();
      scrollActivePillIntoView();
    });
  });
  document.querySelectorAll("[data-select-opt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.quiz) return;
      const item = state.quiz.items[state.quiz.currentIndex];
      const qId = item.questionId;
      if (state.quiz.mode === "practice" && state.quiz.answers.has(qId)) {
        return;
      }
      const origIdx = Number(btn.getAttribute("data-select-opt"));
      state.quiz.answers.set(qId, origIdx);
      persistCurrentDraft();
      render();
    });
  });

  // Results events
  document.getElementById("btn-results-back")?.addEventListener("click", () => {
    state.view = "tabs";
    state.tab = state.resultsReturnTo || "modules";
    render();
  });
  document.getElementById("btn-results-home")?.addEventListener("click", () => {
    state.view = "tabs";
    state.tab = "modules";
    render();
  });
  document.getElementById("btn-retake-module")?.addEventListener("click", () => {
    if (!state.currentAttempt) return;
    startModuleQuiz(state.currentAttempt.moduleId, {
      mode: state.currentAttempt.mode || state.settings.defaultMode || "practice",
      shuffleOptions: Boolean(state.settings.shuffleOptions),
      shuffleQuestions: Boolean(state.settings.shuffleQuestions),
    });
  });
  document.querySelectorAll("[data-res-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.resultsFilter = btn.getAttribute("data-res-filter");
      render();
    });
  });

  // Mistakes tab
  document.getElementById("btn-start-mistakes")?.addEventListener("click", () => {
    const ids = computeMistakeQuestionIds(state.attempts);
    startMistakesQuiz(ids);
  });

  // History tab
  document.getElementById("history-filter")?.addEventListener("change", (e) => {
    state.historyModuleFilter = e.target.value;
    render();
  });
  document.querySelectorAll("[data-open-attempt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-open-attempt");
      const found = state.attempts.find((a) => a.id === id);
      if (!found) return;
      state.currentAttempt = found;
      state.resultsFilter = "all";
      state.resultsReturnTo = "history";
      state.view = "results";
      render();
      window.scrollTo({ top: 0 });
    });
  });

  // Stats & Settings tab
  document.getElementById("setting-theme")?.addEventListener("change", async (e) => {
    state.settings = await saveSettings({ theme: e.target.value });
    applyTheme(state.settings.theme);
    render();
  });
  document.getElementById("setting-mode")?.addEventListener("change", async (e) => {
    state.settings = await saveSettings({ defaultMode: e.target.value });
    render();
  });
  document.getElementById("toggle-shuffle-opts")?.addEventListener("click", async () => {
    state.settings = await saveSettings({ shuffleOptions: !state.settings.shuffleOptions });
    render();
  });
  document.getElementById("toggle-shuffle-qs")?.addEventListener("click", async () => {
    state.settings = await saveSettings({ shuffleQuestions: !state.settings.shuffleQuestions });
    render();
  });
  document.getElementById("btn-export-backup")?.addEventListener("click", async () => {
    const json = await exportBackup();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rentgentest-zaxira-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Zaxira fayli yuklab olindi.");
  });
  document.getElementById("input-import-backup")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importBackup(text);
      state.attempts = await getAllAttempts();
      state.settings = await getSettings();
      applyTheme(state.settings.theme);
      render();
      showToast(`Tiklandi: ${res.added} ta yangi urinish qo'shildi.`);
    } catch (err) {
      showToast(err.message || "Faylni o'qishda xatolik");
    }
  });
  document.getElementById("btn-clear-history")?.addEventListener("click", () => {
    state.confirmDialog = {
      title: "Barcha tarixni o'chirasizmi?",
      body: "Saqlangan barcha urinishlar va tugallanmagan test jarayonlari butunlay o'chiriladi.",
      confirmText: "O'chirish",
      confirmTone: "danger",
      onConfirm: async () => {
        state.confirmDialog = null;
        await clearAllAttempts();
        state.attempts = [];
        state.draftsMap.clear();
        render();
        showToast("Barcha natijalar tozalandi.");
      },
    };
    render();
  });

  // Confirm modal
  document.getElementById("btn-confirm-cancel")?.addEventListener("click", () => {
    state.confirmDialog = null;
    render();
  });
  document.getElementById("btn-confirm-ok")?.addEventListener("click", () => {
    const fn = state.confirmDialog?.onConfirm;
    if (typeof fn === "function") fn();
  });
  document.getElementById("confirm-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "confirm-backdrop") {
      state.confirmDialog = null;
      render();
    }
  });
}

/* ---------------- Bootstrap ---------------- */

async function bootstrap() {
  render();
  await initDB();
  const [attempts, settings, drafts] = await Promise.all([
    getAllAttempts(),
    getSettings(),
    getAllDrafts(),
  ]);

  state.attempts = attempts;
  state.settings = settings;
  state.draftsMap = new Map(drafts.map((d) => [d.moduleId, d]));
  applyTheme(settings.theme);
  await setupCloudConnection();
  if (!state.user && !settings.guestDismissedAuth) {
    state.showAuthModal = true;
  }
  state.ready = true;
  render();

  window.addEventListener("online", () => {
    if (state.user && state.firebaseConfigured) {
      runCloudSync(false);
    }
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    render();
  });

  window.addEventListener("appinstalled", () => {
    state.deferredInstallPrompt = null;
    state.installGuideTab = null;
    showToast("Ilova qurilmangizga o'rnatildi! Endi oflayn ishlaydi.");
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("./sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        state.swReady = true;
        render();
      })
      .catch(() => {
        // ignore if unsupported in file:// or preview contexts
      });
  }
}

bootstrap();
