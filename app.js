function storageNotice(message) {
  const status = document.getElementById("storage-status");
  status.textContent = message;
  status.classList.remove("hidden");
}

function readStored(key, fallback = null) {
  try {
    const raw = readRawStored(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (e) {
    storageNotice("Some saved data couldn't be read. Your original data has been kept on this device.");
    return fallback;
  }
}

function writeStored(key, value) {
  try {
    const raw = JSON.stringify(value);
    localStorage.setItem(key, raw);
    if (activeStorageTransaction && sharedKey(activeStorageTransaction.name, key)) activeStorageTransaction.data[key] = raw;
    return true;
  } catch (e) {
    storageNotice("Couldn't save on this device. Keep this tab open; recent progress may be lost if you close it. Free some storage and try again.");
    return false;
  }
}

// IndexedDB is authoritative during shared mutations. Its read/write transaction
// also serializes tabs whose localStorage mirrors haven't received storage events
// yet. Web Locks avoid needless contention where supported; neither path relies
// on localStorage event timing for correctness. All action callbacks are synchronous.
let storageLockDb;
let activeStorageTransaction = null;

function sharedKey(name, key) {
  if (name === "feedback") return ["offline-trivia:feedback-queue", "offline-trivia:feedback-reported", "offline-trivia:feedback-no-idea", "offline-trivia:feedback-failed"].includes(key);
  if (name === "stats") return key === "offline-trivia:stats";
  if (name === "prefs") return key === "offline-trivia:prefs";
  if (name === "seen") return key.startsWith("offline-trivia:seen:");
  if (name.startsWith("round:")) return key === `offline-trivia:${name}`;
  return false;
}

function readRawStored(key) {
  if (activeStorageTransaction && sharedKey(activeStorageTransaction.name, key)) return activeStorageTransaction.data[key] ?? null;
  return localStorage.getItem(key);
}

function removeStored(key) {
  localStorage.removeItem(key);
  if (activeStorageTransaction && sharedKey(activeStorageTransaction.name, key)) delete activeStorageTransaction.data[key];
}

function storageDatabase() {
  if (!storageLockDb) storageLockDb = new Promise((resolve, reject) => {
    const request = indexedDB.open("offline-trivia-locks", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("locks");
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); storageLockDb = null; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Storage is busy"));
  });
  return storageLockDb;
}

// When IndexedDB can't be opened at all (blocked, disabled, or hung), the app
// keeps working on localStorage alone for the rest of the session instead of
// refusing every save. UNMIRRORED_KEY records that localStorage is now newer
// than IndexedDB, so the next launch that does get IndexedDB reseeds from
// localStorage rather than restoring the older IndexedDB snapshot over it.
const STORAGE_DB_TIMEOUT_MS = 3000;
const UNMIRRORED_KEY = "offline-trivia:storage-unmirrored";
let storageUnmirrored = false;

async function openStorageDatabaseOrNull() {
  if (storageUnmirrored) return null;
  try {
    return await Promise.race([
      storageDatabase(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Storage didn't open in time")), STORAGE_DB_TIMEOUT_MS)),
    ]);
  } catch (e) {
    storageLockDb = null;
    storageUnmirrored = true;
    storageNotice("This browser is limiting storage. Your progress is still saved, but avoid playing in two tabs at once.");
    return null;
  }
}

function runUnmirrored(action) {
  try { localStorage.setItem(UNMIRRORED_KEY, "1"); } catch (e) { /* the action's own writes will report failure */ }
  const result = action();
  if (result && typeof result.then === "function") throw new Error("Storage actions must be synchronous");
  return result;
}

// Empty per-round records (a finished or abandoned round) older than this are
// deleted at launch. While fresh they act as tombstones: a tab whose
// localStorage mirror lags can't resurrect the round from its stale copy.
const EMPTY_ROUND_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

async function restoreStorageMirrors() {
  const db = await openStorageDatabaseOrNull();
  if (!db) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("locks", "readwrite");
      const store = transaction.objectStore("locks");
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
      if (localStorage.getItem(UNMIRRORED_KEY)) {
        // A previous session saved without IndexedDB. Drop every record; each
        // lock then reseeds itself from the (newer) localStorage copy.
        store.clear();
        transaction.oncomplete = () => { localStorage.removeItem(UNMIRRORED_KEY); resolve(); };
        return;
      }
      transaction.oncomplete = resolve;
      let names = [];
      store.getAllKeys().onsuccess = event => { names = event.target.result; };
      store.getAll().onsuccess = event => {
        try {
          event.target.result.forEach((record, index) => {
            if (!record || record.v !== 1 || !record.data || typeof record.data !== "object") return;
            const name = names[index];
            if (name.startsWith("round:") && !Object.keys(record.data).length && Date.now() - (record.updatedAt || 0) > EMPTY_ROUND_RECORD_TTL_MS) {
              store.delete(name);
              return;
            }
            for (const key of Object.keys(localStorage).filter(key => sharedKey(name, key))) {
              if (!Object.hasOwn(record.data, key)) localStorage.removeItem(key);
            }
            for (const [key, raw] of Object.entries(record.data)) {
              if (sharedKey(name, key) && typeof raw === "string" && localStorage.getItem(key) !== raw) localStorage.setItem(key, raw);
            }
          });
        } catch (e) { transaction.abort(); reject(e); }
      };
    });
  } catch (e) {
    storageLockDb = null;
    storageNotice("Couldn't restore all saved data. Keep this tab open and allow browser storage before continuing.");
  }
}

async function withStorageLock(name, action) {
  try {
    const transact = async () => {
      const db = await openStorageDatabaseOrNull();
      if (!db) return runUnmirrored(action);
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("locks", "readwrite");
        const store = transaction.objectStore("locks");
        const request = store.get(name);
        let result;
        request.onsuccess = () => {
          try {
            const data = request.result && request.result.v === 1 ? request.result.data : Object.fromEntries(
              Object.keys(localStorage).filter(key => sharedKey(name, key)).map(key => [key, localStorage.getItem(key)])
            );
            activeStorageTransaction = { name, data };
            result = action();
            if (result && typeof result.then === "function") throw new Error("Storage actions must be synchronous");
            store.put({ v: 1, data, updatedAt: Date.now() }, name);
          } catch (e) { transaction.abort(); reject(e); }
          finally { activeStorageTransaction = null; }
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("Storage operation failed"));
      });
    };
    if (navigator.locks) return await navigator.locks.request(`offline-trivia:${name}`, transact);
    return await transact();
  } catch (e) {
    storageLockDb = null;
    storageNotice("Couldn't safely update saved data. Keep this tab open and allow browser storage, then try again.");
    return null;
  }
}

document.getElementById("storage-reload-btn").onclick = () => window.location.reload();

// Pure rules (round building, resume reconciliation, stats) live in
// game-logic.js, loaded before this file; see test/game-logic.test.js.
const {
  SURVIVAL_LIVES,
  SURVIVAL_POOL_CAP,
  filterByDifficulty,
  buildRound,
  lifelineEliminations,
  reconcileResume,
  starRating,
  defaultStats,
  todayBucket,
  applyGameResult,
  dateKey,
  dailyNumber,
  dailyCategories,
  dailyRound,
  scheduledDailyRound,
  applyDailyResult,
  currentDailyStreak,
  dailyGridText,
  dailyShareText,
} = GameLogic;

// Pure outbox rules for thumbs-down question reports live in
// feedback-queue.js (loaded before this file); see test/feedback-queue.test.js.
const {
  MAX_COMMENT_LENGTH,
  BACKOFF_MAX_MS,
  makeId,
  createReport,
  NO_IDEA_COMMENT,
  isNoIdea,
  enqueue,
  dueItems,
  nextDueAt,
  classify,
  applyOutcome,
  toWireBody,
} = FeedbackQueue;

// Firebase Realtime Database root URL, e.g.
// "https://my-trivia-default-rtdb.firebaseio.com" (no trailing slash).
// Empty = reports queue locally but never upload. See README "Question feedback".
const FEEDBACK_DB_URL = "https://offline-trivia-feedback-default-rtdb.firebaseio.com";

const COUNT_OPTIONS = StorageLogic.COUNT_OPTIONS; // saved settings are validated against the same list
const DIFFICULTY_OPTIONS = [
  { id: "any", label: "Any" },
  { id: "easy", label: "Easy" },
  { id: "medium", label: "Medium" },
  { id: "tricky", label: "Tricky" },
  { id: "hard", label: "Hard" },
  { id: "expert", label: "Expert" },
];
const MODE_OPTIONS = [
  { id: "standard", label: "Standard" },
  { id: "survival", label: "Survival" },
];
const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"];
const CATEGORY_ICONS = {
  friends: "☕",
  "big-bang-theory": "🤓",
  history: "🏛️",
  geography: "🌍",
  "science-technology": "🧪",
  "animals-nature": "🦁",
  "space-astronomy": "🚀",
  "arts-literature": "🎨",
  "film-tv": "🎬",
  music: "🎵",
  sports: "🏆",
  "food-drink": "🍔",
  "mythology-religion": "⚡",
  "world-cultures": "🗺️",
  general: "🧠",
  "business-brands": "💼",
  "civics-law-economics": "⚖️",
  catchphrases: "💬",
  "tv-catchphrases": "📺",
  "games-toys": "🎲",
};
const DEFAULT_CATEGORY_ICON = "🎯";

function categoryIcon(id) {
  return CATEGORY_ICONS[id] || DEFAULT_CATEGORY_ICON;
}

// Fixed per-category accent so the same category always themes the quiz
// screen the same way, independent of the category picker's position-based
// nth-child cycling (data/categories.json order can and does change).
const CATEGORY_COLORS = {
  friends: "--card-1",
  "big-bang-theory": "--card-2",
  history: "--card-3",
  geography: "--card-4",
  "science-technology": "--card-5",
  "animals-nature": "--card-6",
  "space-astronomy": "--card-7",
  "arts-literature": "--card-8",
  "film-tv": "--card-1",
  music: "--card-2",
  sports: "--card-3",
  "food-drink": "--card-4",
  "mythology-religion": "--card-5",
  "world-cultures": "--card-6",
  general: "--card-7",
  "business-brands": "--card-8",
  "civics-law-economics": "--card-1",
  catchphrases: "--card-2",
  "tv-catchphrases": "--card-3",
  "games-toys": "--card-4",
};

function categoryAccentVar(id) {
  return `var(${CATEGORY_COLORS[id] || "--accent"})`;
}

const state = {
  categories: [],
  categoryById: {},
  selectedCategoryIds: new Set(),
  currentCategories: [],
  pendingCategories: [],
  settings: { count: 10, difficulty: "any", mode: "standard" },
  roundSettings: null, // settings snapshot of the active/last-shown round (Play Again replays these, not the picker's current choices)
  roundId: null,
  roundRevision: 0,
  roundPersisted: false,
  roundConflict: false,
  resultsRecorded: false,
  resultsInFlight: false,
  resultsSaveFailed: false, // last attempt to record this round's result failed (storage); ✕/Back then offer to quit instead
  answerPending: null,
  loadedFiles: {}, // { [categoryId]: Promise<Question[]> } — question files are fetched lazily, see ensureLoaded()
  roundQuestions: [],
  currentIndex: 0,
  score: 0,
  streak: 0,
  bestStreak: 0,
  answers: [], // { id, question, options, correctAnswer, selected, wasCorrect, category }
  appBuild: 0, // build number from version.json, stamped onto feedback reports
  lifelineUsed: false, // 50/50 lifeline, one per round
  eliminatedOptions: [], // the 50/50's removed options on the current, unanswered question
  mode: "standard", // "standard" | "survival" — mirrors settings.mode for the active round
  lives: 0, // survival mode only
  daily: null, // "YYYY-MM-DD" while the active round is that day's Daily Challenge
};

const el = {
  categoryList: document.getElementById("category-list"),
  categoriesStatus: document.getElementById("categories-status"),
  appVersion: document.getElementById("app-version"),
  feedbackPending: document.getElementById("feedback-pending"),

  screenCategories: document.getElementById("screen-categories"),
  screenSettings: document.getElementById("screen-settings"),
  screenQuiz: document.getElementById("screen-quiz"),
  screenResults: document.getElementById("screen-results"),

  statsSummary: document.getElementById("stats-summary"),
  categoryCounts: document.getElementById("category-counts"),
  resetStatsBtn: document.getElementById("reset-stats-btn"),
  selectionBar: document.getElementById("selection-bar"),
  selectAllBtn: document.getElementById("select-all-btn"),
  playSelectedBtn: document.getElementById("play-selected-btn"),
  quickPlayBtn: document.getElementById("quick-play-btn"),
  dailyCard: document.getElementById("daily-card"),
  dailyTitle: document.getElementById("daily-title"),
  dailyMeta: document.getElementById("daily-meta"),
  dailyGrid: document.getElementById("daily-grid"),
  dailyBtn: document.getElementById("daily-btn"),
  soundToggleBtn: document.getElementById("sound-toggle-btn"),
  autoAdvanceToggleBtn: document.getElementById("auto-advance-toggle-btn"),
  themeToggleBtn: document.getElementById("theme-toggle-btn"),

  settingsCategoryName: document.getElementById("settings-category-name"),
  modeOptions: document.getElementById("mode-options"),
  countGroup: document.getElementById("count-group"),
  countOptions: document.getElementById("count-options"),
  difficultyOptions: document.getElementById("difficulty-options"),
  settingsAvailability: document.getElementById("settings-availability"),
  startRoundBtn: document.getElementById("start-round-btn"),
  settingsBackBtn: document.getElementById("settings-back-btn"),

  quitBtn: document.getElementById("quit-btn"),
  quizBody: document.getElementById("quiz-body"),
  progressTrack: document.getElementById("progress-track"),
  progressFill: document.getElementById("progress-fill"),
  scoreChip: document.getElementById("score-chip"),
  livesDisplay: document.getElementById("lives-display"),
  questionCounter: document.getElementById("question-counter"),
  questionCategory: document.getElementById("question-category"),
  questionDifficulty: document.getElementById("question-difficulty"),
  noIdeaBtn: document.getElementById("no-idea-btn"),
  reportBtn: document.getElementById("report-btn"),
  questionText: document.getElementById("question-text"),
  optionsList: document.getElementById("options-list"),
  streakBadge: document.getElementById("streak-badge"),
  nextBtn: document.getElementById("next-btn"),
  lifelineBtn: document.getElementById("lifeline-btn"),
  milestoneFlash: document.getElementById("milestone-flash"),

  resultsScore: document.getElementById("results-score"),
  resultsStars: document.getElementById("results-stars"),
  resultsSubtitle: document.getElementById("results-subtitle"),
  resultsStats: document.getElementById("results-stats"),
  resultsDaily: document.getElementById("results-daily"),
  resultsCategoryBreakdown: document.getElementById("results-category-breakdown"),
  resultsReview: document.getElementById("results-review"),
  playAgainBtn: document.getElementById("play-again-btn"),
  chooseCategoryBtn: document.getElementById("choose-category-btn"),

  confettiCanvas: document.getElementById("confetti-canvas"),
  answerAnnouncer: document.getElementById("answer-announcer"),
  updateToast: document.getElementById("update-toast"),
  updateReloadBtn: document.getElementById("update-reload-btn"),
  updateDismissBtn: document.getElementById("update-dismiss-btn"),

  confirmSheetOverlay: document.getElementById("confirm-sheet-overlay"),
  confirmSheet: document.getElementById("confirm-sheet"),
  confirmSheetTitle: document.getElementById("confirm-sheet-title"),
  confirmSheetMessage: document.getElementById("confirm-sheet-message"),
  confirmSheetCancel: document.getElementById("confirm-sheet-cancel"),
  confirmSheetConfirm: document.getElementById("confirm-sheet-confirm"),

  feedbackSheetOverlay: document.getElementById("feedback-sheet-overlay"),
  feedbackSheet: document.getElementById("feedback-sheet"),
  feedbackSheetQuestion: document.getElementById("feedback-sheet-question"),
  feedbackComment: document.getElementById("feedback-comment"),
  feedbackCounter: document.getElementById("feedback-counter"),
  feedbackError: document.getElementById("feedback-error"),
  feedbackCancel: document.getElementById("feedback-cancel"),
  feedbackSubmit: document.getElementById("feedback-submit"),
};

let currentScreen = "categories";

// History model: the browser history holds at most two entries for this
// app — the categories screen (root, depth 0) and whichever other screen is
// showing (depth 1). Moving between non-root screens replaces the depth-1
// entry, so Back always means "go home" (with a quit confirm mid-round)
// instead of exiting the PWA or walking back through every question. Set
// while we're deliberately calling history.back() ourselves, so the popstate
// that follows doesn't get treated as a user Back press.
let ignoreNextPop = false;

function historyDepth() {
  return history.state && typeof history.state.depth === "number" ? history.state.depth : 0;
}

function syncHistory(name) {
  try {
    if (name === "categories") {
      if (historyDepth() > 0) {
        ignoreNextPop = true;
        history.back();
      }
    } else if (historyDepth() > 0) {
      history.replaceState({ depth: 1, screen: name }, "");
    } else {
      history.pushState({ depth: 1, screen: name }, "");
    }
  } catch (e) {
    // history API unavailable (e.g. sandboxed) — Back just won't be intercepted
  }
}

function showScreen(name, { fromHistory = false } = {}) {
  for (const s of [el.screenCategories, el.screenSettings, el.screenQuiz, el.screenResults]) {
    s.classList.add("hidden");
  }
  currentScreen = name;
  if (name === "categories") {
    el.screenCategories.classList.remove("hidden");
    if (state.categories.length) renderCategoryList();
    renderStatsSummary();
    renderCategoryCounts();
    renderQuickPlay();
    renderDailyCard();
    renderFeedbackPending();
  }
  if (name === "settings") el.screenSettings.classList.remove("hidden");
  if (name === "quiz") el.screenQuiz.classList.remove("hidden");
  if (name === "results") el.screenResults.classList.remove("hidden");
  if (!fromHistory) syncHistory(name);
  window.scrollTo(0, 0);
}

window.addEventListener("popstate", async () => {
  if (ignoreNextPop) {
    ignoreNextPop = false;
    return;
  }
  if (feedbackSheetOpen) {
    // Back while the report sheet is open just closes the sheet. Re-push the
    // depth-1 entry the Back press consumed so the app stays on this screen
    // (no history entry is ever pushed when the sheet opens).
    history.pushState({ depth: 1, screen: currentScreen }, "");
    cancelFeedbackSheet();
    return;
  }
  if (historyDepth() > 0) {
    // Forward navigation onto our depth-1 entry — nothing to restore, so
    // collapse it back to the root rather than showing a stale screen.
    ignoreNextPop = true;
    history.back();
    return;
  }
  if (currentScreen === "categories") return;
  if (currentScreen === "quiz") {
    if (state.answerPending) await state.answerPending;
    // Every question is answered (or the survival run is out of lives):
    // Back means "I'm done", so record and show the results rather than
    // offering to throw a finished round away.
    if (roundAnsweredOut() && !state.resultsSaveFailed) {
      await showResults();
      return;
    }
    // Re-push first so the app stays on the quiz entry while the sheet is
    // open; a second Back then re-asks rather than exiting.
    history.pushState({ depth: 1, screen: "quiz" }, "");
    const confirmed = await confirmQuit();
    if (!confirmed) return;
    await abandonRound();
    showScreen("categories");
    return;
  }
  showScreen("categories", { fromHistory: true });
});

const PREFS_KEY = "offline-trivia:prefs";

function systemPrefersLightTheme() {
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
}

function defaultPrefs() {
  return { sound: true, autoAdvance: true, theme: systemPrefersLightTheme() ? "light" : "dark" };
}

function loadPrefs() {
  return StorageLogic.prefs(readStored(PREFS_KEY), defaultPrefs());
}

function savePrefs(prefs) {
  return writeStored(PREFS_KEY, { ...prefs, v: 1 });
}

const prefs = loadPrefs();

// Applied on load (in addition to index.html's inline pre-paint script,
// which only covers the case where a theme was already saved) and again
// whenever the theme toggle is pressed. Also syncs the browser-chrome tint
// (theme-color) so it doesn't stay dark-mode-colored in a light session.
function applyTheme() {
  document.documentElement.setAttribute("data-theme", prefs.theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", prefs.theme === "light" ? "#f6f3fb" : "#0a0714");
}

function renderPrefsRow() {
  el.soundToggleBtn.textContent = prefs.sound ? "🔊 Sound On" : "🔇 Sound Off";
  el.soundToggleBtn.classList.toggle("active", prefs.sound);
  el.autoAdvanceToggleBtn.textContent = prefs.autoAdvance ? "⏭ Auto-Advance On" : "⏭ Auto-Advance Off";
  el.autoAdvanceToggleBtn.classList.toggle("active", prefs.autoAdvance);
  el.themeToggleBtn.textContent = prefs.theme === "light" ? "☀️ Light Mode" : "🌙 Dark Mode";
  el.themeToggleBtn.classList.toggle("active", prefs.theme === "light");
}

el.soundToggleBtn.addEventListener("click", () => withStorageLock("prefs", () => {
  Object.assign(prefs, loadPrefs());
  prefs.sound = !prefs.sound;
  savePrefs(prefs);
  renderPrefsRow();
}));

el.autoAdvanceToggleBtn.addEventListener("click", () => withStorageLock("prefs", () => {
  Object.assign(prefs, loadPrefs());
  prefs.autoAdvance = !prefs.autoAdvance;
  savePrefs(prefs);
  renderPrefsRow();
}));

el.themeToggleBtn.addEventListener("click", () => withStorageLock("prefs", () => {
  Object.assign(prefs, loadPrefs());
  prefs.theme = prefs.theme === "light" ? "dark" : "light";
  savePrefs(prefs);
  applyTheme();
  renderPrefsRow();
}));

applyTheme();
renderPrefsRow();

const PICKER_STATE_KEY = "offline-trivia:picker-state";

// Persists the category picker's selection and the settings screen's
// choices across launches — separate from LAST_ROUND_KEY below, which only
// snapshots a round that was actually started (for Quick Play).
function savePickerState() {
  try {
    localStorage.setItem(
      PICKER_STATE_KEY,
      JSON.stringify({
        v: 1,
        selectedCategoryIds: Array.from(state.selectedCategoryIds),
        settings: state.settings,
      })
    );
  } catch (e) {
    storageNotice("Couldn't save your category selection. Allow browser storage and try again.");
  }
}

function loadPickerState() {
  const value = readStored(PICKER_STATE_KEY);
  if (!value || typeof value !== "object" || (value.v !== undefined && value.v !== 1)) return null;
  return {
    selectedCategoryIds: Array.isArray(value.selectedCategoryIds) ? value.selectedCategoryIds.filter(StorageLogic.categoryId) : [],
    settings: StorageLogic.settings(value.settings),
  };
}

const LAST_ROUND_KEY = "offline-trivia:last-round";

// Snapshot of the last round actually started (not just the picker's current
// selection), so Quick Play always replays what you last played even if
// you've since fiddled with the picker without pressing Play.
function saveLastRoundConfig(categories, settings) {
  try {
    localStorage.setItem(
      LAST_ROUND_KEY,
      JSON.stringify({
        v: 1,
        categoryIds: categories.map((c) => c.id),
        settings,
      })
    );
  } catch (e) {
    storageNotice("Couldn't save Quick Play settings. Allow browser storage and try again.");
  }
}

function loadLastRoundConfig() {
  const value = readStored(LAST_ROUND_KEY);
  if (!value || !Array.isArray(value.categoryIds) || (value.v !== undefined && value.v !== 1)) return null;
  return { categoryIds: [...new Set(value.categoryIds.filter(StorageLogic.categoryId))], settings: StorageLogic.settings(value.settings) };
}

function quickPlayLabel(categories, settings) {
  const names = categories.length <= 2 ? categories.map((c) => c.name).join(" + ") : `${categories.length} Categories`;
  const modeLabel = settings.mode === "survival" ? "Survival" : `${settings.count}Q`;
  const diffOpt = DIFFICULTY_OPTIONS.find((d) => d.id === settings.difficulty);
  return `▶ Quick Play: ${names} (${modeLabel} · ${diffOpt ? diffOpt.label : "Any"})`;
}

// How many questions a category has at a difficulty, without needing its
// question file loaded: uses the counts stamp-version.js writes into
// categories.json, falling back to the loaded questions when present.
function categoryCountAt(cat, difficulty) {
  if (cat.questions) return filterByDifficulty(cat.questions, difficulty).length;
  const counts = cat.difficultyCounts || {};
  // Same rule as filterByDifficulty: "any" leaves Expert out.
  if (difficulty === "any") return (cat.questionCount || 0) - (counts.expert || 0);
  return counts[difficulty] || 0;
}

// Renders (or hides) the Quick Play button based on whether the last-started
// round's categories still exist and still have questions at that
// difficulty. Requires state.categoryById to be populated.
function renderQuickPlay() {
  const cfg = loadLastRoundConfig();
  if (!cfg || !Array.isArray(cfg.categoryIds) || !cfg.settings) {
    el.quickPlayBtn.classList.add("hidden");
    return;
  }
  const categories = cfg.categoryIds.map((id) => state.categoryById[id]).filter(Boolean);
  if (!categories.length) {
    el.quickPlayBtn.classList.add("hidden");
    return;
  }
  const available = categories.reduce((n, c) => n + categoryCountAt(c, cfg.settings.difficulty), 0);
  if (available === 0) {
    el.quickPlayBtn.classList.add("hidden");
    return;
  }
  el.quickPlayBtn.textContent = quickPlayLabel(categories, cfg.settings);
  el.quickPlayBtn.classList.remove("hidden");
  el.quickPlayBtn.onclick = () => {
    withLoaded(el.quickPlayBtn, categories, () => {
      state.settings = { ...state.settings, ...cfg.settings };
      startRound(categories, state.settings);
    });
  };
}

let audioCtx = null;

function getAudioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

function playTone(ctx, freq, startTime, duration, gainPeak) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, startTime);
  gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + duration);
}

// streak escalation: correct-answer tone rises in pitch with the streak,
// capped so it doesn't climb forever on a long run.
function playAnswerSound(wasCorrect, streak) {
  if (!prefs.sound) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  if (wasCorrect) {
    const step = Math.min(streak || 0, 10);
    const pitchUp = 1 + step * 0.035;
    playTone(ctx, 660 * pitchUp, now, 0.12, 0.15);
    playTone(ctx, 880 * pitchUp, now + 0.09, 0.16, 0.15);
  } else {
    playTone(ctx, 220, now, 0.22, 0.12);
  }
}

function vibrate(pattern) {
  if (!prefs.sound) return;
  if (navigator.vibrate) {
    try {
      navigator.vibrate(pattern);
    } catch (e) {
      // vibration unsupported/blocked — safe to ignore
    }
  }
}

// In-theme replacement for window.confirm(). Resolves true/false; only one
// sheet is ever open at a time since the app has no overlapping flows that
// would need it. Behaves like a real modal: focus moves into the sheet and
// back out afterwards, Escape cancels, Tab cycles within the two buttons,
// and everything behind it is made inert so it can't be tabbed or clicked.
let confirmSheetOpen = false;

function showConfirmSheet({ title, message, confirmText = "Confirm", cancelText = "Cancel", danger = false }) {
  if (confirmSheetOpen || feedbackSheetOpen) return Promise.resolve(false);
  confirmSheetOpen = true;
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;
    el.confirmSheetTitle.textContent = title;
    el.confirmSheetMessage.textContent = message;
    el.confirmSheetConfirm.textContent = confirmText;
    el.confirmSheetCancel.textContent = cancelText;
    el.confirmSheetConfirm.classList.toggle("primary-btn", !danger);
    el.confirmSheetConfirm.classList.toggle("danger-btn", danger);
    el.confirmSheetOverlay.classList.remove("hidden");
    document.getElementById("app").inert = true;
    // Cancel is the safe default focus — every use of this sheet is either
    // destructive (quit, reset) or a resume prompt where "Discard" is the
    // action that needs the most deliberate choice anyway.
    el.confirmSheetCancel.focus();

    function cleanup(result) {
      el.confirmSheetOverlay.classList.add("hidden");
      document.getElementById("app").inert = false;
      el.confirmSheetConfirm.removeEventListener("click", onConfirm);
      el.confirmSheetCancel.removeEventListener("click", onCancel);
      el.confirmSheetOverlay.removeEventListener("click", onOverlayClick);
      document.removeEventListener("keydown", onKeyDown, true);
      confirmSheetOpen = false;
      if (previouslyFocused && typeof previouslyFocused.focus === "function" && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
      resolve(result);
    }
    function onConfirm() {
      cleanup(true);
    }
    function onCancel() {
      cleanup(false);
    }
    function onOverlayClick(e) {
      if (e.target === el.confirmSheetOverlay) cleanup(false);
    }
    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup(false);
      } else if (e.key === "Tab") {
        // Only two focusable controls — just bounce between them.
        e.preventDefault();
        const next = document.activeElement === el.confirmSheetCancel ? el.confirmSheetConfirm : el.confirmSheetCancel;
        next.focus();
      }
    }

    el.confirmSheetConfirm.addEventListener("click", onConfirm);
    el.confirmSheetCancel.addEventListener("click", onCancel);
    el.confirmSheetOverlay.addEventListener("click", onOverlayClick);
    document.addEventListener("keydown", onKeyDown, true);
  });
}

// --- Question feedback ---
//
// Thumbs-down reports persist to localStorage immediately (an outbox), then
// upload on their own to a Firebase Realtime Database over plain fetch
// whenever a connection exists. The rules (classification, backoff, queue
// caps) are pure and live in feedback-queue.js. Reporting never touches
// score, streak, lives, seen-ids, stats or the saved active round.

const FEEDBACK_QUEUE_KEY = "offline-trivia:feedback-queue";
const FEEDBACK_REPORTED_KEY = "offline-trivia:feedback-reported";
const FEEDBACK_NO_IDEA_KEY = "offline-trivia:feedback-no-idea"; // like the reported list, for 🤷 marks
const FEEDBACK_DEVICE_KEY = "offline-trivia:feedback-device";
const FEEDBACK_FAILED_KEY = "offline-trivia:feedback-failed"; // pre-2026-11 failed-report list; see migrateLegacyStorage
const FEEDBACK_REPORTED_CAP = 5000;
const FEEDBACK_FETCH_TIMEOUT_MS = 15_000;

// Not clearing these in "Reset Stats" is deliberate: they aren't stats, and
// wiping them would silently throw away reports that haven't uploaded yet.

function loadJsonArray(key) {
  const value = readStored(key, []);
  if (Array.isArray(value)) return value;
  storageNotice("Some saved data needs recovery. Your original data has been kept on this device.");
  return [];
}

function loadFeedbackQueue() {
  let value;
  try {
    const raw = readRawStored(FEEDBACK_QUEUE_KEY);
    try { value = raw === null ? [] : JSON.parse(raw); }
    catch (e) { value = raw; }
  } catch (e) {
    storageNotice("Couldn't read saved reports. Allow browser storage before submitting another report.");
    return [{ original: null, report: null, failed: true, attempts: 0, nextAttemptAt: 0 }];
  }
  const queue = StorageLogic.queue(value);
  // Keep malformed data exportable; never overwrite it with an empty queue.
  return queue || [{ original: value, report: null, failed: true, attempts: 0, nextAttemptAt: 0, lastError: "Saved reports need recovery" }];
}

function saveFeedbackQueue(queue) {
  return writeStored(FEEDBACK_QUEUE_KEY, queue);
}

// Questions this device already reported, or (noIdea) already marked 🤷.
function loadReportedIds(noIdea = false) {
  return new Set([
    ...loadJsonArray(noIdea ? FEEDBACK_NO_IDEA_KEY : FEEDBACK_REPORTED_KEY).filter(StorageLogic.questionId),
    ...loadFeedbackQueue().filter(item => isNoIdea(item.report) === noIdea).map(item => item.report && item.report.questionId).filter(StorageLogic.questionId),
  ]);
}

function addReportedId(questionId, noIdea = false) {
  const key = noIdea ? FEEDBACK_NO_IDEA_KEY : FEEDBACK_REPORTED_KEY;
  const ids = loadJsonArray(key).filter(id => StorageLogic.questionId(id) && id !== questionId);
  ids.push(questionId);
  return writeStored(key, ids.slice(-FEEDBACK_REPORTED_CAP));
}

function newReportId() {
  return makeId(crypto.getRandomValues(new Uint8Array(16)));
}

let memoryDeviceId = null;

// Random per-install id (no PII); lets the server rules tell "same device
// retrying" apart from "someone else overwriting a report".
function getDeviceId() {
  try {
    const saved = localStorage.getItem(FEEDBACK_DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{22}$/.test(saved)) return saved;
  } catch (e) {
    // fall through to the in-memory id
  }
  if (!memoryDeviceId) {
    memoryDeviceId = newReportId();
    try {
      localStorage.setItem(FEEDBACK_DEVICE_KEY, memoryDeviceId);
    } catch (e) {
      // storage unavailable — the id lasts for this session only
    }
  }
  return memoryDeviceId;
}

function feedbackBaseUrl() {
  const url = String(FEEDBACK_DB_URL || "").replace(/\/+$/, "");
  return url.startsWith("https://") ? url : "";
}

function renderFeedbackPending() {
  const queue = loadFeedbackQueue();
  const failed = queue.filter(item => item.failed).length;
  const pending = queue.filter(item => !item.failed).length;
  el.feedbackPending.textContent = [
    pending ? `${pending} report${pending === 1 ? "" : "s"} waiting to upload` : "",
    failed ? `${failed} report${failed === 1 ? "" : "s"} need attention` : "",
  ].filter(Boolean).join(" · ");
  el.feedbackPending.classList.toggle("hidden", !pending && !failed);
  document.getElementById("feedback-recovery").classList.toggle("hidden", !pending && !failed);
  document.getElementById("feedback-retry-btn").classList.toggle("hidden", !failed);
}

async function submitFeedback({ question, selected, comment, context }) {
  let report;
  try {
    report = createReport({ id: newReportId(), question, selected, comment, context, deviceId: getDeviceId(), appBuild: state.appBuild, now: Date.now() });
    if (!StorageLogic.report(report)) return { ok: false, message: "This question's report needs recovery. Please export your reports." };
  } catch (e) { return { ok: false }; }
  const result = await withStorageLock("feedback", () => {
    const queue = loadFeedbackQueue();
    if (loadReportedIds(isNoIdea(report)).has(question.id)) return { ok: true };
    let next;
    try { next = enqueue(queue, report); }
    catch (e) { return { ok: false, message: "Your report queue is full. Upload or export existing reports before trying again." }; }
    if (!saveFeedbackQueue(next)) return { ok: false };
    addReportedId(question.id, isNoIdea(report));
    return { ok: true };
  });
  renderFeedbackPending();
  if (result && result.ok) flushFeedback();
  return result || { ok: false };
}

document.getElementById("feedback-export-btn").onclick = () => {
  // Include the raw value too, so even invalid JSON can be recovered without loss.
  const raw = {};
  try { raw[FEEDBACK_QUEUE_KEY] = localStorage.getItem(FEEDBACK_QUEUE_KEY); } catch (e) { storageNotice("Couldn't read reports for export."); return; }
  const url = URL.createObjectURL(new Blob([JSON.stringify({ v: 1, exportedAt: new Date().toISOString(), reports: loadFeedbackQueue(), raw }, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "offline-trivia-reports.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

document.getElementById("feedback-retry-btn").onclick = async () => {
  await withStorageLock("feedback", () => {
    const next = loadFeedbackQueue().map(item => StorageLogic.report(item.report) ? { ...item, failed: false, attempts: 0, nextAttemptAt: 0, lastError: "" } : item);
    saveFeedbackQueue(next);
    if (next.some(item => item.failed)) storageNotice("Some reports need manual recovery. Export reports to keep a copy.");
  });
  renderFeedbackPending();
  flushFeedback();
};

let feedbackFlushInFlight = false;
let feedbackRetryTimer = null;

async function sendFeedbackItem(base, item) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEEDBACK_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/feedback/${encodeURIComponent(item.report.id)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toWireBody(item.report)),
      cache: "no-store",
      signal: controller.signal,
    });
    return { status: res.status };
  } catch (e) {
    return { networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

// Reserve delivery across tabs, but keep the storage lock out of the network
// wait so another tab can enqueue while a request is pending.
async function flushFeedback() {
  const base = feedbackBaseUrl();
  if (!base || feedbackFlushInFlight) return;
  feedbackFlushInFlight = true;
  let wasOffline = false;
  try {
    const pending = dueItems(loadFeedbackQueue(), Date.now());
    for (const candidate of pending) {
      const reservation = await withStorageLock("feedback", () => {
        const queue = loadFeedbackQueue();
        const item = queue.find(it => it.report && it.report.id === candidate.report.id);
        if (!item || item.failed || item.nextAttemptAt > Date.now() || (item.sendingUntil || 0) > Date.now()) return null;
        item.sendingUntil = Date.now() + FEEDBACK_FETCH_TIMEOUT_MS + 5000;
        item.deliveryToken = newReportId();
        return saveFeedbackQueue(queue) ? { ...item } : null;
      });
      if (!reservation) continue;
      const result = await sendFeedbackItem(base, reservation);
      const outcome = classify(result);
      await withStorageLock("feedback", () => {
        const queue = loadFeedbackQueue();
        const item = queue.find(it => it.report && it.report.id === reservation.report.id);
        if (!item || item.deliveryToken !== reservation.deliveryToken) return;
        delete item.sendingUntil;
        delete item.deliveryToken;
        const next = applyOutcome(queue, item.report.id, outcome, Date.now(), result.status);
        saveFeedbackQueue(next);
      });
      if (outcome === "offline") { wasOffline = true; break; }
    }
  } finally {
    feedbackFlushInFlight = false;
    renderFeedbackPending();
    scheduleFeedbackRetry({ wasOffline });
  }
}

// iOS Safari has no Background Sync, so the page drives delivery itself. The
// timer covers the case where the `online` event doesn't fire (also flaky on
// iOS). After an offline stop everything is still due immediately, hence the
// 60s floor — a 5s one would poll for an entire flight.
function scheduleFeedbackRetry({ wasOffline = false } = {}) {
  if (feedbackRetryTimer) {
    clearTimeout(feedbackRetryTimer);
    feedbackRetryTimer = null;
  }
  if (!feedbackBaseUrl()) return;
  const due = nextDueAt(loadFeedbackQueue());
  if (due === null) return;
  const floor = wasOffline ? 60_000 : 5_000;
  const delay = Math.min(Math.max(due - Date.now(), floor), BACKOFF_MAX_MS);
  feedbackRetryTimer = setTimeout(flushFeedback, delay);
}

function setReportButtonState(btn, reported) {
  btn.classList.toggle("reported", reported);
  btn.disabled = reported;
  btn.setAttribute("aria-pressed", reported ? "true" : "false");
  btn.setAttribute("aria-label", reported ? "Question reported" : "Report a problem with this question");
  btn.textContent = reported ? "👎 Reported" : "👎";
}

// The first tap on 🤷 only arms it ("Sure?"); a second one within this time confirms.
const NO_IDEA_CONFIRM_MS = 4000;
// A tap this soon after the first is a double-tap, not an answer to "Sure?".
const NO_IDEA_DOUBLE_TAP_MS = 350;
let noIdeaArmedAt = 0; // 0 = not armed
let noIdeaTimer = null;

function setNoIdeaButtonState(marked) {
  const btn = el.noIdeaBtn;
  clearTimeout(noIdeaTimer);
  noIdeaArmedAt = 0;
  btn.classList.remove("armed");
  btn.classList.toggle("reported", marked);
  btn.disabled = marked;
  btn.setAttribute("aria-pressed", marked ? "true" : "false");
  btn.setAttribute("aria-label", marked ? "Marked as very hard" : "No idea: mark this question as very hard");
  btn.textContent = marked ? "🤷 Noted" : "🤷";
}

// Report sheet. Modeled on showConfirmSheet, but with its own keydown handler
// (that one traps Tab between exactly two buttons) and top-anchored in CSS so
// the iOS keyboard doesn't cover it. Resolves true if a report was saved.
// Opening it pushes no history entry; Back is handled in the popstate handler.
let feedbackSheetOpen = false;
let cancelFeedbackSheet = () => {};

function openFeedbackSheet({ question, selected, context }) {
  if (feedbackSheetOpen || confirmSheetOpen) return Promise.resolve(false);
  feedbackSheetOpen = true;
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;
    el.feedbackSheetQuestion.textContent = question.question;
    let closed = false;
    el.feedbackComment.value = "";
    el.feedbackCounter.textContent = `0/${MAX_COMMENT_LENGTH}`;
    el.feedbackError.classList.add("hidden");
    el.feedbackSubmit.disabled = false;
    el.feedbackSheetOverlay.classList.remove("hidden");
    document.getElementById("app").inert = true;
    el.feedbackComment.focus();

    function cleanup(result) {
      if (closed) return;
      closed = true;
      el.feedbackSheetOverlay.classList.add("hidden");
      document.getElementById("app").inert = false;
      el.feedbackSubmit.removeEventListener("click", onSubmit);
      el.feedbackCancel.removeEventListener("click", onCancel);
      el.feedbackSheetOverlay.removeEventListener("click", onOverlayClick);
      el.feedbackComment.removeEventListener("input", onInput);
      document.removeEventListener("keydown", onKeyDown, true);
      feedbackSheetOpen = false;
      cancelFeedbackSheet = () => {};
      if (previouslyFocused && typeof previouslyFocused.focus === "function" && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
      resolve(result);
    }
    function onCancel() {
      cleanup(false);
    }
    let submitting = false;
    async function onSubmit() {
      if (submitting) return;
      submitting = true;
      el.feedbackSubmit.disabled = true;
      const res = await submitFeedback({ question, selected, comment: el.feedbackComment.value, context });
      if (closed) return;
      submitting = false;
      el.feedbackSubmit.disabled = false;
      if (!res.ok) {
        el.feedbackError.textContent = res.message || "Couldn't save your report on this device. Keep your comment and try again.";
        el.feedbackError.classList.remove("hidden");
        return;
      }
      announce("Thanks — report saved. It'll upload next time you're online.");
      cleanup(true);
    }
    function onOverlayClick(e) {
      if (e.target === el.feedbackSheetOverlay) cleanup(false);
    }
    function onInput() {
      el.feedbackCounter.textContent = `${el.feedbackComment.value.length}/${MAX_COMMENT_LENGTH}`;
    }
    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup(false);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const order = [el.feedbackComment, el.feedbackCancel, el.feedbackSubmit];
        const at = order.indexOf(document.activeElement);
        const step = e.shiftKey ? -1 : 1;
        order[(at + step + order.length) % order.length].focus();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onSubmit();
      }
    }

    cancelFeedbackSheet = onCancel;
    el.feedbackSubmit.addEventListener("click", onSubmit);
    el.feedbackCancel.addEventListener("click", onCancel);
    el.feedbackSheetOverlay.addEventListener("click", onOverlayClick);
    el.feedbackComment.addEventListener("input", onInput);
    document.addEventListener("keydown", onKeyDown, true);
  });
}

// Quiz-screen 👎: available before and after answering (a broken question is
// often obvious before you pick).
el.reportBtn.addEventListener("click", async () => {
  if (state.answerPending) await state.answerPending;
  const q = state.roundQuestions[state.currentIndex];
  if (!q) return;
  // Otherwise a correct answer's auto-advance fires behind the open sheet.
  // Not restarted afterwards — the player taps Next.
  clearAutoAdvanceTimer();
  const answered = state.answers.length > state.currentIndex;
  const saved = await openFeedbackSheet({
    question: q,
    selected: answered ? state.answers[state.currentIndex].selected : null,
    context: answered ? "quiz-after-answer" : "quiz-before-answer",
  });
  if (!saved) return;
  setReportButtonState(el.reportBtn, true);
  // The button is disabled now, so focus can't go back to it.
  if (!el.nextBtn.classList.contains("layout-hidden")) el.nextBtn.focus();
  else el.questionText.focus();
});

function armNoIdeaButton() {
  // Like 👎: otherwise auto-advance takes the question away before the second tap.
  clearAutoAdvanceTimer();
  noIdeaArmedAt = Date.now();
  el.noIdeaBtn.classList.add("armed");
  el.noIdeaBtn.textContent = "🤷 Sure?";
  el.noIdeaBtn.setAttribute("aria-label", "Tap again to mark this question as very hard");
  announce("Tap again to mark this question as very hard.");
  noIdeaTimer = setTimeout(() => setNoIdeaButtonState(false), NO_IDEA_CONFIRM_MS);
}

// 🤷 is two taps on the button itself, no sheet: it says "too hard", not
// "something's wrong", and can't be undone once uploaded.
el.noIdeaBtn.addEventListener("click", async () => {
  if (!noIdeaArmedAt) { armNoIdeaButton(); return; }
  if (Date.now() - noIdeaArmedAt < NO_IDEA_DOUBLE_TAP_MS) return;
  clearTimeout(noIdeaTimer); // no reset to 🤷 while the mark is being saved
  if (state.answerPending) await state.answerPending;
  const index = state.currentIndex, roundId = state.roundId;
  const q = state.roundQuestions[index];
  if (!q) return;
  const answered = state.answers.length > index;
  const result = await submitFeedback({
    question: q,
    selected: answered ? state.answers[index].selected : null,
    comment: NO_IDEA_COMMENT,
    context: answered ? "quiz-after-answer" : "quiz-before-answer",
  });
  if (!result.ok) {
    storageNotice(result.message || "Couldn't save your mark on this device. Try again.");
    if (state.roundId === roundId && state.currentIndex === index) setNoIdeaButtonState(false);
    return;
  }
  announce("Marked as very hard.");
  // Auto-advance may have moved on while the mark was being saved.
  if (currentScreen !== "quiz" || state.roundId !== roundId || state.currentIndex !== index) return;
  const hadFocus = document.activeElement === el.noIdeaBtn || document.activeElement === document.body;
  setNoIdeaButtonState(true);
  if (!hadFocus) return;
  if (!el.nextBtn.classList.contains("layout-hidden")) el.nextBtn.focus();
  else el.questionText.focus();
});

// Question files (~6MB across all categories) are fetched only when a
// round actually needs them, not at startup — the category picker renders
// straight from categories.json's stamped counts. Each file is fetched at
// most once per session; a failed fetch is forgotten so a retry can work
// (e.g. first ever launch on flaky wifi).
function ensureLoaded(categories) {
  return Promise.all(
    categories.map((cat) => {
      if (cat.questions) return cat.questions;
      if (!state.loadedFiles[cat.id]) {
        state.loadedFiles[cat.id] = fetch(`data/${cat.file}`)
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          })
          .then((questions) => {
            // Stored files omit the per-question "category" (implied by the
            // file, stripped at ship time to shrink the payload) — every
            // downstream consumer (seen tracking, stats, results) keys off
            // q.category, so re-attach it here.
            for (const q of questions) q.category = cat.id;
            cat.questions = questions;
            return questions;
          })
          .catch((e) => {
            delete state.loadedFiles[cat.id];
            throw e;
          });
      }
      return state.loadedFiles[cat.id];
    })
  );
}

// Runs `action` once the given categories' questions are loaded, with the
// triggering button disabled and relabelled "Loading…" meanwhile (a no-op
// flash when everything is already in memory).
async function withLoaded(button, categories, action) {
  const label = button.textContent;
  const wasDisabled = button.disabled;
  button.disabled = true;
  button.textContent = "Loading…";
  try {
    await ensureLoaded(categories);
  } catch (e) {
    button.disabled = wasDisabled;
    button.textContent = label;
    el.categoriesStatus.textContent = "Couldn't load those questions. Check your connection and try again.";
    return;
  }
  button.disabled = wasDisabled;
  button.textContent = label;
  action();
}

async function loadCategories() {
  try {
    const res = await fetch("data/categories.json");
    const categories = await res.json();

    state.categories = categories.map((cat) => ({ ...cat }));
    state.categoryById = {};
    for (const cat of state.categories) state.categoryById[cat.id] = cat;

    // A categories.json without stamped counts (never shipped since the
    // counts were introduced, or hand-edited) falls back to loading the
    // files up front so the picker still shows real numbers.
    const unstamped = state.categories.filter((c) => typeof c.questionCount !== "number");
    if (unstamped.length) {
      await Promise.all(unstamped.map((c) => ensureLoaded([c]).catch(() => { c.questions = []; })));
      for (const c of unstamped) c.questionCount = c.questions.length;
    }

    const savedPicker = loadPickerState();
    if (savedPicker) {
      state.settings = savedPicker.settings;
      state.selectedCategoryIds = new Set(
        savedPicker.selectedCategoryIds.filter((id) => state.categoryById[id])
      );
    }

    renderCategoryList();
    renderCategoryCounts();
    renderQuickPlay();
    renderDailyCard();
    await tryResumeActiveRound();
  } catch (e) {
    el.categoriesStatus.textContent = "Couldn't load categories. Try reopening the app.";
  }
}

// Takes already-loaded stats: the picker and the question-bank footer each
// render every category, and re-reading/re-validating stats per row was
// ~40 parses per home-screen render.
function categoryStatsLine(stats, catId) {
  const s = stats.byCategory && stats.byCategory[catId];
  if (!s || !s.totalQuestions) return null;
  return `${Math.round((s.totalCorrect / s.totalQuestions) * 100)}% avg`;
}

// The picker and settings screens rebuild their buttons on every tap; this
// puts keyboard focus back on the rebuilt twin of whatever button had it,
// instead of dropping it to <body>.
function keepFocus(container, render) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.dataset.focusKey : undefined;
  render();
  if (key === undefined) return;
  const twin = [...container.querySelectorAll("[data-focus-key]")].find((b) => b.dataset.focusKey === key);
  if (twin && !twin.disabled) twin.focus();
}

function renderCategoryList() {
  keepFocus(el.categoryList, renderCategoryCards);
  el.categoriesStatus.textContent = "";
  renderSelectionBar();
}

function renderCategoryCards() {
  el.categoryList.innerHTML = "";
  const stats = loadStats();
  for (const cat of state.categories) {
    const btn = document.createElement("button");
    const isSelected = state.selectedCategoryIds.has(cat.id);
    btn.className = "category-card" + (isSelected ? " selected" : "");
    btn.setAttribute("aria-pressed", String(isSelected));
    const count = categoryCountAt(cat, "any");
    btn.disabled = count === 0;
    const statLine = categoryStatsLine(stats, cat.id);
    const metaLine = `${count} question${count === 1 ? "" : "s"}${statLine ? " · " + statLine : ""}`;
    btn.innerHTML = `
      <span class="category-check" aria-hidden="true"></span>
      <span class="category-icon" aria-hidden="true">${categoryIcon(cat.id)}</span>
      <span class="category-info">
        <span class="category-name"></span>
        <span class="category-meta"></span>
      </span>
    `;
    btn.querySelector(".category-name").textContent = cat.name;
    btn.querySelector(".category-meta").textContent = metaLine;
    btn.dataset.focusKey = cat.id;
    btn.addEventListener("click", () => toggleCategorySelection(cat.id));
    el.categoryList.appendChild(btn);
  }
}

function renderCategoryCounts() {
  if (!state.categories.length) {
    el.categoryCounts.classList.add("hidden");
    return;
  }
  el.categoryCounts.classList.remove("hidden");
  el.categoryCounts.innerHTML = `<p class="settings-label">Question Bank</p>`;
  const stats = loadStats();
  for (const cat of state.categories) {
    const statLine = categoryStatsLine(stats, cat.id);
    const value = `${categoryCountAt(cat, "any")} questions${statLine ? " · " + statLine : ""}`;
    el.categoryCounts.appendChild(breakdownRow(cat.name, value));
  }
}

function breakdownRow(label, value) {
  const row = document.createElement("div");
  row.className = "category-breakdown-row";
  const name = document.createElement("span");
  name.textContent = label;
  const val = document.createElement("span");
  val.className = "stats-value";
  val.textContent = value;
  row.append(name, val);
  return row;
}

function toggleCategorySelection(catId) {
  if (state.selectedCategoryIds.has(catId)) {
    state.selectedCategoryIds.delete(catId);
  } else {
    state.selectedCategoryIds.add(catId);
  }
  savePickerState();
  renderCategoryList();
}

function playableCategories() {
  return state.categories.filter((c) => categoryCountAt(c, "any") > 0);
}

function renderSelectionBar() {
  const playable = playableCategories();
  if (playable.length === 0) {
    el.selectionBar.classList.add("hidden");
    return;
  }
  el.selectionBar.classList.remove("hidden");

  const allSelected = playable.every((c) => state.selectedCategoryIds.has(c.id));
  el.selectAllBtn.textContent = allSelected ? "Clear Selection" : "Select All";
  el.selectAllBtn.onclick = () => {
    if (allSelected) {
      state.selectedCategoryIds.clear();
    } else {
      for (const c of playable) state.selectedCategoryIds.add(c.id);
    }
    savePickerState();
    renderCategoryList();
  };

  const count = state.selectedCategoryIds.size;
  el.playSelectedBtn.disabled = count === 0;
  el.playSelectedBtn.textContent = count === 0 ? "Play Selected" : `Play Selected (${count})`;
}

el.playSelectedBtn.addEventListener("click", () => {
  const categories = state.categories.filter((c) => state.selectedCategoryIds.has(c.id));
  if (!categories.length) return;
  withLoaded(el.playSelectedBtn, categories, () => openSettings(categories));
});

function openSettings(categories) {
  state.pendingCategories = categories;
  renderSettingsScreen();
  showScreen("settings");
}

function settingsTitle(categories) {
  if (categories.length === 1) return categories[0].name;
  if (categories.length <= 3) return categories.map((c) => c.name).join(", ");
  return `${categories.length} Categories`;
}

function renderSettingsScreen() {
  keepFocus(el.screenSettings, renderSettingsControls);
}

function renderSettingsControls() {
  el.settingsCategoryName.textContent = settingsTitle(state.pendingCategories);
  const combinedQuestions = state.pendingCategories.flatMap((c) => c.questions);

  el.modeOptions.innerHTML = "";
  for (const mode of MODE_OPTIONS) {
    const btn = document.createElement("button");
    btn.className = "toggle-btn" + (state.settings.mode === mode.id ? " active" : "");
    btn.setAttribute("aria-pressed", String(state.settings.mode === mode.id));
    btn.textContent = mode.label;
    btn.dataset.focusKey = `mode:${mode.id}`;
    btn.addEventListener("click", () => {
      state.settings.mode = mode.id;
      savePickerState();
      renderSettingsScreen();
    });
    el.modeOptions.appendChild(btn);
  }

  const isSurvival = state.settings.mode === "survival";
  el.countGroup.classList.toggle("hidden", isSurvival);

  el.countOptions.innerHTML = "";
  for (const count of COUNT_OPTIONS) {
    const btn = document.createElement("button");
    btn.className = "toggle-btn" + (state.settings.count === count ? " active" : "");
    btn.setAttribute("aria-pressed", String(state.settings.count === count));
    btn.textContent = count;
    btn.dataset.focusKey = `count:${count}`;
    btn.addEventListener("click", () => {
      state.settings.count = count;
      savePickerState();
      renderSettingsScreen();
    });
    el.countOptions.appendChild(btn);
  }

  el.difficultyOptions.innerHTML = "";
  for (const diff of DIFFICULTY_OPTIONS) {
    const btn = document.createElement("button");
    btn.className = "toggle-btn" + (state.settings.difficulty === diff.id ? " active" : "");
    btn.setAttribute("aria-pressed", String(state.settings.difficulty === diff.id));
    const count = filterByDifficulty(combinedQuestions, diff.id).length;
    btn.innerHTML = `${diff.label}<span class="toggle-btn-count">${count}</span>`;
    btn.dataset.focusKey = `difficulty:${diff.id}`;
    btn.addEventListener("click", () => {
      state.settings.difficulty = diff.id;
      savePickerState();
      renderSettingsScreen();
    });
    el.difficultyOptions.appendChild(btn);
  }

  const pool = filterByDifficulty(combinedQuestions, state.settings.difficulty);
  if (isSurvival) {
    const cap = Math.min(SURVIVAL_POOL_CAP, pool.length);
    el.settingsAvailability.textContent = pool.length === 0
      ? "No questions available at this difficulty — pick another."
      : `Survival: ${SURVIVAL_LIVES} lives. Up to ${cap} questions from this difficulty.`;
  } else {
    const actualCount = Math.min(state.settings.count, pool.length);
    if (pool.length === 0) {
      el.settingsAvailability.textContent = "No questions available at this difficulty — pick another.";
    } else if (actualCount < state.settings.count) {
      el.settingsAvailability.textContent = `Only ${pool.length} questions available at this difficulty — round will use all ${pool.length}.`;
    } else {
      el.settingsAvailability.textContent = state.settings.difficulty === "any"
        ? `${pool.length} questions available. Expert ones only come up if you pick Expert.`
        : `${pool.length} questions available at this difficulty.`;
    }
  }
  el.startRoundBtn.disabled = pool.length === 0;
}

el.settingsBackBtn.addEventListener("click", () => showScreen("categories"));
el.startRoundBtn.addEventListener("click", () => startRound(state.pendingCategories, state.settings));

function seenStorageKey(categoryId) {
  return `offline-trivia:seen:${categoryId}`;
}

function loadSeenIds(categoryId) {
  return new Set(loadJsonArray(seenStorageKey(categoryId)).filter(StorageLogic.questionId));
}

function saveSeenIds(categoryId, seenSet) {
  return writeStored(seenStorageKey(categoryId), Array.from(seenSet));
}

const ACTIVE_ROUND_KEY = "offline-trivia:active-round"; // pre-2026-11 single save; see migrateLegacyStorage

// Checkpointed after every answer and every "Next" tap, so an iOS PWA that
// gets backgrounded/reloaded mid-round (or mid-flight) can pick back up
// instead of losing all progress. Only ever saved at a question boundary
// (not mid-reveal), so resuming always lands on a fresh, unanswered
// question. The lifeline is checkpointed too so reloads cannot restore a used
// lifeline; tryResumeActiveRound reconciles answers before continuing.
function roundStorageKey(id) { return `offline-trivia:round:${id}`; }

function saveActiveRound() {
  const snapshot = {
    v: 1, roundId: state.roundId, revision: state.roundRevision + 1, savedAt: Date.now(),
    currentCategoryIds: state.currentCategories.map(c => c.id), roundQuestions: state.roundQuestions,
    currentIndex: state.currentIndex, score: state.score, streak: state.streak, bestStreak: state.bestStreak,
    answers: state.answers, lifelineUsed: state.lifelineUsed, eliminatedOptions: state.eliminatedOptions, mode: state.mode, lives: state.lives, settings: state.roundSettings,
    daily: state.daily,
  };
  const ok = writeStored(roundStorageKey(state.roundId), snapshot);
  if (ok) { state.roundRevision = snapshot.revision; state.roundPersisted = true; }
  return ok;
}

function clearActiveRound(roundId = state.roundId) {
  try {
    if (roundId) removeStored(roundStorageKey(roundId));
  } catch (e) { storageNotice("Couldn't clear the saved round. Its result will still be counted only once."); }
}

const ROUND_KEY_PREFIX = "offline-trivia:round:";
const SAVED_ROUND_NOTICE = "A saved round couldn't be restored. Other progress is still available; the original save has been kept.";

// Round saves that couldn't be restored. They're kept for recovery, but the
// notice would otherwise repeat on every launch, so the player can discard them.
const badRoundKeys = new Set();

function flagBadRoundSave(key) {
  badRoundKeys.add(key);
  storageNotice(SAVED_ROUND_NOTICE);
  document.getElementById("discard-bad-saves-btn").classList.remove("hidden");
}

document.getElementById("discard-bad-saves-btn").onclick = async () => {
  const confirmed = await showConfirmSheet({
    title: "Discard the unreadable round?",
    message: "It can't be resumed. This removes it from this device.",
    confirmText: "Discard",
    cancelText: "Keep",
    danger: true,
  });
  if (!confirmed) return;
  for (const key of badRoundKeys) {
    // The legacy key isn't a shared (locked) key; round saves are.
    if (key === ACTIVE_ROUND_KEY) { try { localStorage.removeItem(key); } catch (e) { continue; } }
    else if (await withStorageLock(key.slice("offline-trivia:".length), () => { removeStored(key); return true; }) !== true) continue;
    badRoundKeys.delete(key);
  }
  if (badRoundKeys.size) return;
  document.getElementById("discard-bad-saves-btn").classList.add("hidden");
  document.getElementById("storage-status").classList.add("hidden");
};

function loadActiveRound() {
  const candidates = [];
  try {
    const completed = loadStats().completedRoundIds;
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(ROUND_KEY_PREFIX)) continue;
      const saved = StorageLogic.round(readStored(key));
      if (!saved) { flagBadRoundSave(key); continue; }
      // The key carries the round's identity even if the save itself lost it.
      if (!saved.roundId) saved.roundId = key.slice(ROUND_KEY_PREFIX.length);
      if (completed.includes(saved.roundId)) {
        // Already counted (its clear must have failed). Delete it now, while
        // its id is still in the capped completedRoundIds list, so it can
        // never resurface and be counted twice.
        withStorageLock(key.slice("offline-trivia:".length), () => removeStored(key));
        continue;
      }
      candidates.push(saved);
    }
  } catch (e) { storageNotice("Saved rounds aren't available. Allow browser storage to resume progress."); }
  return candidates.sort((a, b) => b.savedAt - a.savedAt)[0] || null;
}

// One-time upgrade of storage written before 2026-11: the single legacy
// `active-round` save becomes a per-round `round:<id>` save, and the old
// failed-reports list joins the outbox as failed items (still exportable and
// retryable from the home screen). Delete this, ACTIVE_ROUND_KEY,
// FEEDBACK_FAILED_KEY and hashLegacyRound once no device can still hold
// those keys. Unversioned prefs/stats are deliberately still accepted by
// StorageLogic: they're only rewritten on a toggle or a game, so rejecting
// them would silently reset them.
async function migrateLegacyStorage() {
  let legacyRound, legacyFailures;
  try {
    legacyRound = localStorage.getItem(ACTIVE_ROUND_KEY);
    legacyFailures = localStorage.getItem(FEEDBACK_FAILED_KEY);
  } catch (e) { return; }

  if (legacyRound !== null) {
    let raw = null;
    try { raw = JSON.parse(legacyRound); } catch (e) { /* stays null */ }
    const saved = StorageLogic.round(raw);
    if (!saved) {
      flagBadRoundSave(ACTIVE_ROUND_KEY); // the key is left untouched for recovery
    } else {
      // Same identity older builds derived, so a legacy round that was
      // already counted is still recognised as completed.
      const roundId = saved.roundId || `legacy-${hashLegacyRound(raw)}`;
      await withStorageLock(`round:${roundId}`, () => {
        const key = roundStorageKey(roundId);
        if (readRawStored(key) !== null || writeStored(key, { ...raw, v: 1, roundId, revision: 0 })) localStorage.removeItem(ACTIVE_ROUND_KEY);
      });
    }
  }

  if (legacyFailures !== null) {
    await withStorageLock("feedback", () => {
      const raw = readRawStored(FEEDBACK_FAILED_KEY);
      if (raw === null) return; // another tab migrated it first
      let items;
      try { items = JSON.parse(raw); } catch (e) { items = [raw]; }
      if (!Array.isArray(items)) items = [items];
      const queue = loadFeedbackQueue();
      for (const item of items) {
        if (item && StorageLogic.report(item.report)) {
          if (!queue.some(q => q.report && q.report.id === item.report.id)) {
            queue.push({ report: item.report, failed: true, attempts: 0, nextAttemptAt: 0, lastError: String(item.status || "") });
          }
        } else {
          queue.push({ report: null, original: item, failed: true, attempts: 0, nextAttemptAt: 0, lastError: "Saved report needs recovery" });
        }
      }
      // Every legacy failure is kept, even past MAX_QUEUE (enqueue only caps new reports).
      if (saveFeedbackQueue(queue)) removeStored(FEEDBACK_FAILED_KEY);
    });
  }
}

function hashLegacyRound(value) {
  let hash = 2166136261;
  for (const char of JSON.stringify(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}

function roundIsCurrent() {
  if (state.roundConflict) return false;
  if (!state.roundPersisted) return true;
  const saved = readStored(roundStorageKey(state.roundId));
  // A save without a valid revision reads as 0, the same as StorageLogic.round
  // (build 326 migrated legacy rounds without one).
  const storedRevision = saved && Number.isSafeInteger(saved.revision) && saved.revision >= 0 ? saved.revision : 0;
  if (saved && storedRevision === state.roundRevision) return true;
  state.roundConflict = true;
  clearAutoAdvanceTimer();
  storageNotice("This round changed in another tab. Reload saved progress to continue with the latest answers.");
  document.getElementById("storage-reload-btn").classList.remove("hidden");
  return false;
}

// Offers to resume a round saved by saveActiveRound(). Requires
// state.categoryById to already be populated, so this must run after
// loadCategories() resolves.
async function tryResumeActiveRound() {
  let saved = loadActiveRound();
  if (!saved) return;

  const categories = saved.currentCategoryIds.map((id) => state.categoryById[id]);
  if (categories.some((c) => !c)) return; // categories didn't load — try again next launch

  const { answeredCount, finished: promptFinished } = reconcileResume(saved);
  const confirmed = await showConfirmSheet({
    title: promptFinished ? "See your last round?" : saved.daily ? "Resume your Daily Challenge?" : "Resume your round?",
    message: promptFinished
      ? "Your last round's results are ready."
      : `Question ${answeredCount + 1} of ${saved.roundQuestions.length}.${saved.daily && answeredCount ? " Discarding counts the rest as misses." : ""}`,
    confirmText: promptFinished ? "See Results" : "Resume",
    cancelText: "Discard",
  });
  const latest = StorageLogic.round(readStored(roundStorageKey(saved.roundId)));
  if (latest) saved = { ...latest, roundId: latest.roundId || saved.roundId };
  const { mode: savedMode, lives: savedLives, finished, currentIndex } = reconcileResume(saved);
  state.roundId = saved.roundId;
  state.roundRevision = saved.revision;
  state.roundPersisted = !!readStored(roundStorageKey(saved.roundId));
  state.roundConflict = false;
  state.resultsRecorded = false;
  state.resultsSaveFailed = false;
  if (!confirmed) {
    await withStorageLock(`round:${state.roundId}`, clearActiveRound);
    if (saved.daily) {
      await forfeitDaily(saved.daily, saved.answers, saved.roundQuestions.length);
      renderDailyCard();
    }
    return;
  }

  state.currentCategories = categories;
  state.roundQuestions = saved.roundQuestions;
  state.score = saved.score;
  state.streak = saved.streak;
  state.bestStreak = saved.bestStreak;
  state.answers = saved.answers;
  state.lifelineUsed = !!saved.lifelineUsed;
  state.mode = savedMode;
  state.lives = savedLives;
  state.roundSettings = saved.settings; // StorageLogic.round always fills settings
  state.daily = saved.daily;
  state.eliminatedOptions = saved.eliminatedOptions;
  state.currentIndex = currentIndex;
  // The save was there when the prompt opened, so another tab finished or
  // quit this round meanwhile. Re-saving it would bring a quit round back.
  if (!state.roundPersisted) {
    storageNotice("That round was finished or quit in another tab.");
    return;
  }

  if (finished) {
    el.progressFill.style.width = "100%";
    showResults();
  } else {
    showScreen("quiz");
    renderQuestion();
  }
}

const STATS_KEY = "offline-trivia:stats";

function loadStats() {
  return StorageLogic.stats(readStored(STATS_KEY), defaultStats());
}

function saveStats(stats) { return writeStored(STATS_KEY, { ...stats, v: 1 }); }

async function recordGameResult(score, total, answers, bestStreak, mode) {
  const roundId = state.roundId, daily = state.daily;
  return withStorageLock("stats", () => {
    const prior = loadStats();
    if (prior.completedRoundIds.includes(roundId)) return { prior, updated: prior };
    const updated = applyGameResult(prior, { score, total, answers, bestStreak, mode });
    // Same transaction as completedRoundIds, so a daily can't count twice.
    if (daily) updated.daily = applyDailyResult(prior.daily, daily, answers);
    // Capped: only rounds whose save might still linger need remembering, and
    // loadActiveRound deletes any such save it finds.
    updated.completedRoundIds = [...prior.completedRoundIds, roundId].slice(-StorageLogic.MAX_COMPLETED_ROUND_IDS);
    if (!saveStats(updated)) return null;
    return { prior, updated };
  });
}

function renderStatsSummary() {
  const stats = loadStats();
  if (stats.gamesPlayed === 0) {
    el.statsSummary.classList.add("hidden");
    el.resetStatsBtn.classList.add("hidden");
    return;
  }
  el.statsSummary.classList.remove("hidden");
  el.resetStatsBtn.classList.remove("hidden");

  const overallPct = stats.totalQuestions > 0
    ? Math.round((stats.totalCorrect / stats.totalQuestions) * 100)
    : 0;
  const overallLine =
    `${stats.gamesPlayed} ${stats.gamesPlayed === 1 ? "game" : "games"} · ${overallPct}% avg · ${Math.round(stats.bestPct)}% best`;

  const today = todayBucket(stats);
  const todayLine = today.gamesPlayed === 0
    ? "No games yet"
    : `${today.gamesPlayed} ${today.gamesPlayed === 1 ? "game" : "games"} · ${Math.round((today.totalCorrect / today.totalQuestions) * 100)}% avg`;

  const lastLine = !stats.lastGame
    ? "—"
    : stats.lastGame.mode === "survival"
      ? `Survival: ${stats.lastGame.score}`
      : `${Math.round(stats.lastGame.pct)}% (${stats.lastGame.score}/${stats.lastGame.total})`;

  const survivalRow = stats.bestSurvivalScore > 0
    ? `<div class="stats-row"><span>Best Survival</span><span class="stats-value">💀 ${stats.bestSurvivalScore}</span></div>`
    : "";

  el.statsSummary.innerHTML = `
    <div class="stats-row"><span>Overall</span><span class="stats-value">${overallLine}</span></div>
    <div class="stats-row"><span>Today</span><span class="stats-value">${todayLine}</span></div>
    <div class="stats-row"><span>Last Game</span><span class="stats-value">${lastLine}</span></div>
    <div class="stats-row"><span>Best Streak</span><span class="stats-value">🔥 ${stats.bestStreak}</span></div>
    ${survivalRow}
  `;
}

el.resetStatsBtn.addEventListener("click", async () => {
  const confirmed = await showConfirmSheet({
    title: "Reset all stats?",
    message: "This can't be undone.",
    confirmText: "Reset",
    cancelText: "Cancel",
    danger: true,
  });
  if (!confirmed) return;
  await withStorageLock("stats", () => {
    // Keep completion identities so an already-open results tab cannot re-add a reset game.
    // The Daily Challenge streak is kept too: it's a record of days, not of scores.
    const { completedRoundIds, daily } = loadStats();
    saveStats({ ...defaultStats(), completedRoundIds, daily });
  });
  renderStatsSummary();
  renderCategoryCounts();
});

// True once every question has an answer, or a survival run is out of
// lives — whether or not the results have been recorded yet.
function roundAnsweredOut() {
  if (!state.answers.length) return false;
  return state.answers.length >= state.roundQuestions.length || (state.mode === "survival" && state.lives <= 0);
}

// `settings` is passed explicitly (rather than read from state.settings) so
// Play Again and Quick Play replay the round that was actually played, not
// whatever the picker currently says.
async function startRound(categories, settings) {
  return withStorageLock("seen", () => {
    if (!categories.length || !categories.every(cat => Array.isArray(cat.questions))) return;
    settings = StorageLogic.settings(settings);
    if (!categories.some(cat => filterByDifficulty(cat.questions, settings.difficulty).length)) return;
    state.roundId = newReportId();
    state.roundRevision = 0;
    state.roundPersisted = false;
    state.roundConflict = false;
    state.resultsRecorded = false;
    state.resultsInFlight = false;
    state.resultsSaveFailed = false;
    state.currentCategories = categories;
    state.roundSettings = { ...settings };
    state.mode = settings.mode;
    state.daily = null;
    saveLastRoundConfig(categories, state.roundSettings);

    // Balanced draw across categories with per-category, per-difficulty
    // repeat avoidance — see GameLogic.buildRound. Each question keeps its own
    // real category (q.category), so a mixed round still tracks "seen" per
    // underlying category, not per round.
    const seenIn = {};
    for (const cat of categories) seenIn[cat.id] = loadSeenIds(cat.id);
    const round = buildRound(categories, state.roundSettings, seenIn);
    state.roundQuestions = round.questions;

    // Only mark a question "seen" once it's actually answered (in
    // selectAnswer) — marking the whole round up front meant quitting before
    // reaching a question still permanently burned it out of the pool. A
    // category whose pool ran dry had its history cleared, though, and that
    // needs persisting now so the next round sees the same starting point.
    for (const catId of round.resetCategoryIds) {
      const seen = loadSeenIds(catId);
      for (const q of filterByDifficulty(categories.find(cat => cat.id === catId).questions, settings.difficulty)) seen.delete(q.id);
      saveSeenIds(catId, seen);
    }

    state.currentIndex = 0;
    state.score = 0;
    state.streak = 0;
    state.bestStreak = 0;
    state.answers = [];
    state.lifelineUsed = false;
    state.eliminatedOptions = [];
    state.lives = state.mode === "survival" ? SURVIVAL_LIVES : 0;
    saveActiveRound();
    showScreen("quiz");
    renderQuestion();
  });
}

// ---- Daily Challenge ---------------------------------------------------
// The same 10 questions for everyone on a given day, whatever build their phone
// has: data/daily.json lists them per date. A date it doesn't have is picked from
// the date alone (GameLogic.dailyRound). Both work fully offline. One attempt per
// day; the streak lives in stats.daily, recorded with the game result.

let dailySchedule = null;
async function loadDailySchedule() {
  if (!dailySchedule) {
    try {
      const res = await fetch("data/daily.json");
      if (res.ok) dailySchedule = await res.json();
    } catch (e) {
      // Not cached and no connection: the date alone decides, and the next try asks again.
    }
  }
  return dailySchedule || {};
}

async function startDailyRound() {
  const today = dateKey();
  if (loadStats().daily.lastDate === today) return renderDailyCard();
  el.dailyBtn.disabled = true;
  const scheduled = (await loadDailySchedule())[today];
  el.dailyBtn.disabled = false;
  const categories = scheduled
    ? playableCategories().filter((c) => scheduled.some(([id]) => id === c.id))
    : dailyCategories(playableCategories(), today);
  if (!categories.length) return;
  await withLoaded(el.dailyBtn, categories, async () => {
    const questions = scheduledDailyRound(scheduled, categories, today) || dailyRound(categories, today);
    if (!questions.length) return;
    const roundId = newReportId();
    await withStorageLock(`round:${roundId}`, () => {
      state.roundId = roundId;
      state.roundRevision = 0;
      state.roundPersisted = false;
      state.roundConflict = false;
      state.resultsRecorded = false;
      state.resultsInFlight = false;
      state.resultsSaveFailed = false;
      // Only the categories the questions came from: StorageLogic.round
      // rejects a save whose questions aren't in currentCategoryIds.
      state.currentCategories = categories.filter((c) => questions.some((q) => q.category === c.id));
      state.roundSettings = { count: 10, difficulty: "any", mode: "standard" };
      state.mode = "standard";
      state.daily = today;
      state.roundQuestions = questions;
      state.currentIndex = 0;
      state.score = 0;
      state.streak = 0;
      state.bestStreak = 0;
      state.answers = [];
      state.lifelineUsed = false;
      state.eliminatedOptions = [];
      state.lives = 0;
      saveActiveRound();
      showScreen("quiz");
      renderQuestion();
    });
  });
}

function timeUntilTomorrow(now = new Date()) {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const mins = Math.max(1, Math.ceil((midnight - now) / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

function renderDailyCard() {
  if (!state.categories.length || !playableCategories().length) {
    el.dailyCard.classList.add("hidden");
    return;
  }
  const today = dateKey();
  const daily = loadStats().daily;
  const streak = currentDailyStreak(daily, today);
  const played = daily.lastDate === today;
  el.dailyCard.classList.remove("hidden");
  el.dailyCard.classList.toggle("played", played);
  if (played) {
    el.dailyTitle.textContent = `Daily #${dailyNumber(today)}: ${daily.lastScore}/${daily.lastTotal}`;
    el.dailyGrid.textContent = dailyGridText(daily.lastResults);
    el.dailyGrid.classList.remove("hidden");
    el.dailyMeta.textContent = `🔥 ${streak}-day streak · next in ${timeUntilTomorrow()}`;
    el.dailyBtn.textContent = "Share";
    el.dailyBtn.onclick = () => shareDaily(el.dailyBtn, dailyShareText(today, daily.lastResults, streak));
  } else {
    el.dailyTitle.textContent = `📅 Daily Challenge #${dailyNumber(today)}`;
    el.dailyGrid.classList.add("hidden");
    el.dailyMeta.textContent = streak > 0
      ? `🔥 ${streak}-day streak. Play today to keep it!`
      : "10 questions, the same for everyone today";
    el.dailyBtn.textContent = "Play";
    el.dailyBtn.onclick = startDailyRound;
  }
}

function flashButtonLabel(button, label) {
  const original = button.textContent;
  button.textContent = label;
  setTimeout(() => { if (button.textContent === label) button.textContent = original; }, 1600);
}

// Phones get the native share sheet; desktops copy to the clipboard.
async function shareDaily(button, text) {
  const touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  if (navigator.share && touch) {
    try { await navigator.share({ text }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(text);
    flashButtonLabel(button, "Copied!");
  } catch (e) {
    flashButtonLabel(button, "Couldn't copy");
  }
}

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function flashMilestone() {
  if (prefersReducedMotion()) return;
  el.milestoneFlash.classList.remove("flash");
  void el.milestoneFlash.offsetWidth;
  el.milestoneFlash.classList.add("flash");
}

function updateStreakBadge(animate) {
  if (state.streak >= 2) {
    el.streakBadge.textContent = `🔥 ${state.streak}`;
    el.streakBadge.classList.remove("hidden");
    el.streakBadge.classList.toggle("tier-2", state.streak >= 5 && state.streak < 10);
    el.streakBadge.classList.toggle("tier-3", state.streak >= 10);
    if (animate) {
      el.streakBadge.style.animation = "none";
      void el.streakBadge.offsetWidth;
      el.streakBadge.style.animation = "";
      if (state.streak >= 5 && state.streak % 5 === 0) flashMilestone();
    }
  } else {
    el.streakBadge.classList.remove("tier-2", "tier-3");
    el.streakBadge.classList.add("hidden");
  }
  el.quizBody.classList.toggle("streak-glow-2", state.streak >= 5 && state.streak < 10);
  el.quizBody.classList.toggle("streak-glow-3", state.streak >= 10);
}

// Updates the bits of the quiz header that change independent of a full
// question re-render: score (every mode), plus either the progress
// bar/counter (standard) or the hearts display (survival, since there's no
// fixed round length to show a fraction of).
function renderQuizStatus() {
  el.scoreChip.textContent = `🎯 ${state.score}`;
  el.scoreChip.setAttribute("aria-label", `Score: ${state.score}`);
  if (state.mode === "survival") {
    el.progressTrack.classList.add("hidden");
    el.questionCounter.classList.add("hidden");
    el.livesDisplay.classList.remove("hidden");
    el.livesDisplay.textContent = "❤️".repeat(Math.max(state.lives, 0)) + "🤍".repeat(Math.max(SURVIVAL_LIVES - state.lives, 0));
    el.livesDisplay.setAttribute("aria-label", `Lives left: ${Math.max(state.lives, 0)} of ${SURVIVAL_LIVES}`);
  } else {
    el.progressTrack.classList.remove("hidden");
    el.questionCounter.classList.remove("hidden");
    el.livesDisplay.classList.add("hidden");
    el.questionCounter.textContent = `${state.currentIndex + 1}/${state.roundQuestions.length}`;
    el.progressFill.style.width = `${(state.currentIndex / state.roundQuestions.length) * 100}%`;
  }
}

// Long stems and long option sets get a smaller type size so a worst-case
// question still fits a short phone screen without pushing the options
// (and Next) below the fold. Thresholds are in characters of stem text and
// of the longest option, tuned against the corpus's longest entries.
function textSizeClass(q) {
  const longestOption = Math.max(...q.options.map((o) => o.length));
  if (q.question.length > 220 || longestOption > 60) return "text-xs";
  if (q.question.length > 150 || longestOption > 40) return "text-sm";
  return "";
}

// Screen-reader announcement (visually hidden aria-live region). Cleared
// then set on a tick so identical consecutive messages still get read.
function announce(message) {
  el.answerAnnouncer.textContent = "";
  setTimeout(() => {
    el.answerAnnouncer.textContent = message;
  }, 50);
}

function renderQuestion() {
  clearAutoAdvanceTimer();
  window.scrollTo(0, 0);
  const q = state.roundQuestions[state.currentIndex];
  const cat = state.categoryById[q.category];
  el.questionCategory.textContent = `${categoryIcon(q.category)} ${cat ? cat.name : q.category}`;
  const diff = DIFFICULTY_OPTIONS.find((d) => d.id === q.difficulty && d.id !== "any");
  el.questionDifficulty.textContent = diff ? diff.label : "";
  el.questionDifficulty.className = "difficulty-pill" + (diff ? ` difficulty-${diff.id}` : " hidden");
  el.questionText.textContent = q.question;
  el.quizBody.classList.remove("text-sm", "text-xs");
  const sizeClass = textSizeClass(q);
  if (sizeClass) el.quizBody.classList.add(sizeClass);
  el.screenQuiz.style.setProperty("--current-accent", categoryAccentVar(q.category));
  // The report button is reused across questions, so reset it every time.
  setReportButtonState(el.reportBtn, loadReportedIds().has(q.id));
  setNoIdeaButtonState(loadReportedIds(true).has(q.id));
  renderQuizStatus();
  el.nextBtn.classList.add("layout-hidden");
  updateStreakBadge(false);
  // No 50:50 in the Daily Challenge: everyone's score is compared.
  el.lifelineBtn.classList.toggle("layout-hidden", state.lifelineUsed || !!state.daily);

  // Re-trigger the entrance animation on a fresh question (remove/reflow/add,
  // same trick flashMilestone uses) — a plain class add wouldn't restart the
  // animation on consecutive questions since the class never actually leaves.
  for (const target of [el.questionCategory, el.questionDifficulty, el.questionText]) {
    target.classList.remove("question-enter");
    void target.offsetWidth;
    target.classList.add("question-enter");
  }

  el.optionsList.innerHTML = "";
  q.shuffledOptions.forEach((opt, i) => {
    const btn = document.createElement("button");
    btn.className = "option-btn option-enter";
    btn.style.animationDelay = `${i * 40}ms`;
    btn.dataset.option = opt;

    const badge = document.createElement("span");
    badge.className = "option-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = OPTION_LETTERS[i] || "";

    const label = document.createElement("span");
    label.className = "option-label";
    label.textContent = opt;

    btn.appendChild(badge);
    btn.appendChild(label);
    btn.addEventListener("click", () => selectAnswer(opt));
    el.optionsList.appendChild(btn);
  });
  if (state.answers.length === state.currentIndex) applyEliminations();
}

el.lifelineBtn.addEventListener("click", () => {
  const index = state.currentIndex, roundId = state.roundId;
  withStorageLock(`round:${roundId}`, () => {
    if (currentScreen !== "quiz" || state.currentIndex !== index || state.roundId !== roundId || state.answers.length !== index || state.lifelineUsed || !roundIsCurrent()) return;
    state.eliminatedOptions = lifelineEliminations(state.roundQuestions[state.currentIndex]);
    applyEliminations();
    state.lifelineUsed = true;
    el.lifelineBtn.classList.add("layout-hidden");
    saveActiveRound();
  });
});

// Greys out the 50/50's removed options; renderQuestion calls it too, so a
// resumed round shows the same two options removed.
function applyEliminations() {
  for (const btn of el.optionsList.children) {
    if (!state.eliminatedOptions.includes(btn.dataset.option)) continue;
    btn.disabled = true;
    btn.classList.add("eliminated");
  }
}

function markOptionResult(btn, symbol) {
  // Color alone isn't enough (colorblind-friendly) — pair it with a symbol.
  const icon = document.createElement("span");
  icon.className = "option-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = symbol;
  btn.appendChild(icon);
}

// The answer is recorded inside the round's storage transaction, but only
// revealed (sound, colors, Next, auto-advance) once that transaction has
// committed. If the commit fails, the answer is rolled back in memory and in
// the localStorage mirror, so the question stays answerable here and the next
// launch (which restores from IndexedDB) agrees with what the screen showed.
async function selectAnswer(selected) {
  const index = state.currentIndex, roundId = state.roundId;
  // Unlock audio while still inside the tap (iOS needs a user gesture).
  if (prefs.sound) { try { getAudioCtx(); } catch (e) { /* no audio */ } }
  let before = null;
  const operation = withStorageLock(`round:${roundId}`, () => {
    if (currentScreen !== "quiz" || state.roundId !== roundId || state.currentIndex !== index || state.answers.length !== index || !roundIsCurrent()) return null;
    const q = state.roundQuestions[state.currentIndex];
    if (!q || !q.options.includes(selected)) return null;
    before = {
      raw: readRawStored(roundStorageKey(roundId)), score: state.score, streak: state.streak, bestStreak: state.bestStreak,
      lives: state.lives, eliminatedOptions: state.eliminatedOptions, revision: state.roundRevision, persisted: state.roundPersisted,
    };
    const wasCorrect = selected === q.answer;
    if (wasCorrect) {
      state.score++;
      state.streak++;
      if (state.streak > state.bestStreak) state.bestStreak = state.streak;
    } else {
      state.streak = 0;
      if (state.mode === "survival") state.lives--;
    }
    state.answers.push({
      id: q.id,
      question: q.question,
      options: q.shuffledOptions,
      correctAnswer: q.answer,
      selected,
      wasCorrect,
      category: q.category,
    });
    state.eliminatedOptions = [];
    saveActiveRound();
    return { q, wasCorrect };
  }).then((answer) => {
    if (answer) revealAnswer(answer.q, selected, answer.wasCorrect);
    else if (before && state.roundId === roundId && state.answers.length === index + 1) rollBackAnswer(roundId, before);
  });
  state.answerPending = operation;
  try { return await operation; }
  finally { if (state.answerPending === operation) state.answerPending = null; }
}

function rollBackAnswer(roundId, before) {
  state.answers.pop();
  Object.assign(state, {
    score: before.score, streak: before.streak, bestStreak: before.bestStreak, lives: before.lives,
    eliminatedOptions: before.eliminatedOptions, roundRevision: before.revision, roundPersisted: before.persisted,
  });
  // Re-sync the mirror with IndexedDB, which rolled back. A direct write on
  // purpose: the storage lock is what just failed.
  try {
    if (before.raw === null) localStorage.removeItem(roundStorageKey(roundId));
    else localStorage.setItem(roundStorageKey(roundId), before.raw);
  } catch (e) { /* the next launch restores the mirror from IndexedDB anyway */ }
  renderQuizStatus();
  updateStreakBadge(false);
}

function revealAnswer(q, selected, wasCorrect) {
  try { playAnswerSound(wasCorrect, state.streak); } catch (e) { /* Audio must never interrupt a saved answer. */ }
  vibrate(wasCorrect ? 40 : [30, 60, 30]);
  updateStreakBadge(true);
  renderQuizStatus();
  withStorageLock("seen", () => {
    const seen = loadSeenIds(q.category);
    seen.add(q.id);
    saveSeenIds(q.category, seen);
  });

  el.lifelineBtn.classList.add("layout-hidden");

  for (const btn of el.optionsList.children) {
    btn.disabled = true;
    if (btn.dataset.option === q.answer) {
      btn.classList.add("correct");
      markOptionResult(btn, "✓");
    } else if (btn.dataset.option === selected) {
      btn.classList.add("incorrect");
      markOptionResult(btn, "✗");
    }
  }

  const roundWillBeOver = state.mode === "survival" && state.lives <= 0
    ? true
    : state.currentIndex + 1 >= state.roundQuestions.length;
  el.nextBtn.classList.remove("layout-hidden");
  el.nextBtn.textContent = roundWillBeOver ? "See Results" : "Next";

  announce(
    wasCorrect
      ? `Correct. Score ${state.score}.`
      : `Wrong. The answer was ${q.answer}.${state.mode === "survival" ? ` ${state.lives} ${state.lives === 1 ? "life" : "lives"} left.` : ""}`
  );

  // Auto-advance only past correct answers, so a miss still waits for a
  // manual tap — the point is to read the correct answer, not rush past it.
  if (wasCorrect && prefs.autoAdvance) {
    autoAdvanceTimer = setTimeout(advanceToNext, 1200);
  }
}

let autoAdvanceTimer = null;

function clearAutoAdvanceTimer() {
  if (autoAdvanceTimer) {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }
}

async function advanceToNext() {
  const index = state.currentIndex, roundId = state.roundId;
  if (state.answerPending) await state.answerPending;
  clearAutoAdvanceTimer();
  if (currentScreen !== "quiz") return;
  if (confirmSheetOpen || feedbackSheetOpen) return;
  if (roundAnsweredOut()) {
    await showResults();
    return;
  }
  const finished = await withStorageLock(`round:${roundId}`, () => {
    if (currentScreen !== "quiz" || state.roundId !== roundId || state.currentIndex !== index || state.answers.length !== index + 1 || !roundIsCurrent()) return false;
    if (state.mode === "survival" && state.lives <= 0) return true;
    state.currentIndex++;
    if (state.currentIndex < state.roundQuestions.length) {
      saveActiveRound();
      renderQuestion();
      return false;
    }
    el.progressFill.style.width = "100%";
    return true;
  });
  if (finished) await showResults();
}

el.nextBtn.addEventListener("click", advanceToNext);

// Desktop/keyboard play: 1-4 or A-D picks an option, Enter/Space advances
// once Next is showing, L uses the lifeline. Ignored while the confirm or
// feedback sheet is open or when focus is in a text field (the feedback
// sheet's comment box is one).
document.addEventListener("keydown", (e) => {
  if (currentScreen !== "quiz" || confirmSheetOpen || feedbackSheetOpen) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;

  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  let optionIndex = -1;
  if (key >= "1" && key <= "9") optionIndex = Number(key) - 1;
  else if (OPTION_LETTERS.includes(key)) optionIndex = OPTION_LETTERS.indexOf(key);

  if (optionIndex >= 0) {
    const btn = el.optionsList.children[optionIndex];
    if (btn && !btn.disabled) {
      e.preventDefault();
      btn.click();
    }
    return;
  }
  if ((key === "Enter" || key === " ") && !el.nextBtn.classList.contains("layout-hidden")) {
    // Let a focused button handle its own Enter/Space so it isn't fired twice.
    if (tag === "BUTTON") return;
    e.preventDefault();
    advanceToNext();
    return;
  }
  if (key === "L" && !el.lifelineBtn.classList.contains("layout-hidden")) {
    e.preventDefault();
    el.lifelineBtn.click();
  }
});

// Asks whether to abandon the in-progress round. The auto-advance timer is
// cleared up front, not after the sheet resolves: a pending timer (set after
// answering correctly) could otherwise fire while the sheet is open and
// silently call showResults() underneath it.
async function confirmQuit() {
  if (state.answerPending) await state.answerPending;
  clearAutoAdvanceTimer();
  const forfeits = !!state.daily && state.answers.length > 0;
  return showConfirmSheet({
    title: forfeits ? "Quit today's Daily Challenge?" : "Quit this round?",
    message: forfeits
      ? "You only get one try a day. Unanswered questions will count as misses."
      : "Your progress will be lost.",
    confirmText: "Quit",
    cancelText: "Keep Playing",
    danger: true,
  });
}

// Quitting a Daily Challenge after answering anything uses up the day:
// otherwise a quit (having seen answers revealed) would buy a clean retry.
// Unanswered questions count as misses. Quitting before the first answer
// is free.
async function forfeitDaily(date, answers, total) {
  if (!date || !answers.length) return;
  await withStorageLock("stats", () => {
    const stats = loadStats();
    saveStats({ ...stats, daily: applyDailyResult(stats.daily, date, answers, total) });
  });
}

async function abandonRound() {
  clearAutoAdvanceTimer();
  const roundId = state.roundId;
  withStorageLock(`round:${roundId}`, () => clearActiveRound(roundId));
  if (state.daily) await forfeitDaily(state.daily, state.answers, state.roundQuestions.length);
  state.daily = null;
  state.roundQuestions = [];
  state.currentIndex = 0;
  state.score = 0;
  state.streak = 0;
  state.bestStreak = 0;
  state.answers = [];
  state.lifelineUsed = false;
  state.eliminatedOptions = [];
  state.lives = 0;
}

el.quitBtn.addEventListener("click", async () => {
  if (state.answerPending) await state.answerPending;
  // A finished round (including a survival run that just lost its last
  // life) goes to its results instead of being discarded unrecorded. Only a
  // round whose result couldn't be saved falls through to the quit confirm.
  if (roundAnsweredOut() && !state.resultsSaveFailed) {
    await showResults();
    return;
  }
  const confirmed = await confirmQuit();
  if (!confirmed) return;
  await abandonRound();
  showScreen("categories");
});

function renderResultsCategoryBreakdown(answers) {
  const byCategory = new Map();
  for (const a of answers) {
    if (!byCategory.has(a.category)) byCategory.set(a.category, { total: 0, correct: 0 });
    const entry = byCategory.get(a.category);
    entry.total++;
    if (a.wasCorrect) entry.correct++;
  }

  if (byCategory.size <= 1) {
    el.resultsCategoryBreakdown.classList.add("hidden");
    el.resultsCategoryBreakdown.innerHTML = "";
    return;
  }

  el.resultsCategoryBreakdown.innerHTML = "";
  for (const [catId, e] of byCategory.entries()) {
    const name = state.categoryById[catId] ? state.categoryById[catId].name : catId;
    el.resultsCategoryBreakdown.appendChild(breakdownRow(name, `${e.correct}/${e.total}`));
  }
  el.resultsCategoryBreakdown.classList.remove("hidden");
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

// Animates a number counting up from 0 to `value`, calling onUpdate(current)
// every frame. Jumps straight to the final value under prefers-reduced-motion
// (same skip-entirely pattern confettiBurst/flashMilestone already use).
function animateCountUp(value, onUpdate, duration = 700) {
  if (prefersReducedMotion() || value <= 0) {
    onUpdate(value);
    return;
  }
  const start = performance.now();
  function frame(now) {
    // The frame's timestamp can be earlier than `start`, hence the lower bound.
    const t = Math.max(0, Math.min((now - start) / duration, 1));
    onUpdate(Math.round(value * easeOutCubic(t)));
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function playStarChime(index) {
  if (!prefs.sound) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  playTone(ctx, 520 + index * 140, ctx.currentTime, 0.18, 0.14);
}

// Lights up the earned stars one at a time with a rising chime, instead of
// all appearing at once. Lights them all immediately (no stagger, no sound)
// under prefers-reduced-motion.
function revealResultsStars(score, total) {
  const lit = starRating(score, total);
  el.resultsStars.innerHTML = [1, 2, 3].map(() => `<span class="star">★</span>`).join("");
  const starEls = [...el.resultsStars.children];
  if (prefersReducedMotion()) {
    starEls.forEach((s, i) => s.classList.toggle("lit", i < lit));
    return;
  }
  starEls.forEach((s, i) => {
    setTimeout(() => {
      if (i < lit) {
        s.classList.add("lit");
        playStarChime(i);
      }
    }, 260 + i * 260);
  });
}

const CONFETTI_COLORS = ["--card-1", "--card-2", "--card-3", "--card-4", "--card-5", "--card-6", "--card-7", "--card-8"]
  .map((v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim());

// Lightweight particle burst for a perfect score / new best / new streak
// record. No deps, per CLAUDE.md's no-build-step rule. Skips entirely under
// prefers-reduced-motion rather than trying to offer a static substitute.
function confettiBurst() {
  if (prefersReducedMotion()) return;
  const canvas = el.confettiCanvas;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const count = 140;
  const particles = Array.from({ length: count }, () => ({
    x: Math.random() * window.innerWidth,
    y: -20 - Math.random() * window.innerHeight * 0.4,
    vx: (Math.random() - 0.5) * 3,
    vy: 2 + Math.random() * 3,
    size: 5 + Math.random() * 5,
    color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
    rotation: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.3,
  }));

  const duration = 2600;
  const start = performance.now();

  function frame(now) {
    const elapsed = now - start;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.02;
      p.rotation += p.spin;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.max(0, 1 - elapsed / duration);
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    }
    if (elapsed < duration) {
      requestAnimationFrame(frame);
    } else {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }
  }
  requestAnimationFrame(frame);
}

async function showResults() {
  if (state.resultsRecorded || state.resultsInFlight || !roundAnsweredOut()) return;
  state.resultsInFlight = true;
  const roundId = state.roundId;
  clearAutoAdvanceTimer();
  // answers.length rather than roundQuestions.length: for survival the pool
  // is a fixed cap (SURVIVAL_POOL_CAP) that's usually much larger than how
  // far the player actually got, so the pool size is never the right
  // denominator — only what was actually answered is.
  const total = state.answers.length;
  const recorded = await recordGameResult(state.score, total, state.answers, state.bestStreak, state.mode);
  if (state.roundId !== roundId) return;
  state.resultsInFlight = false;
  state.resultsSaveFailed = !recorded;
  if (!recorded) {
    // A completed save restored on launch has no visible quiz yet. Present its
    // final answer again so the result-save retry is always reachable.
    state.currentIndex = Math.max(0, state.answers.length - 1);
    showScreen("quiz");
    renderQuestion();
    const answer = state.answers[state.currentIndex];
    for (const button of el.optionsList.children) {
      button.disabled = true;
      if (button.dataset.option === answer.correctAnswer) button.classList.add("correct");
      else if (button.dataset.option === answer.selected) button.classList.add("incorrect");
    }
    el.lifelineBtn.classList.add("layout-hidden");
    el.nextBtn.classList.remove("layout-hidden");
    el.nextBtn.textContent = "Retry saving results";
    return;
  }
  state.resultsRecorded = true;
  const { prior: priorStats, updated: updatedStats } = recorded;
  await withStorageLock(`round:${state.roundId}`, clearActiveRound);

  const isSurvival = state.mode === "survival";
  const isNewBest = isSurvival
    ? updatedStats.bestSurvivalScore > priorStats.bestSurvivalScore
    : Math.round(updatedStats.bestPct) > Math.round(priorStats.bestPct);
  const isNewStreakRecord = updatedStats.bestStreak > priorStats.bestStreak;
  const isPerfect = !isSurvival && total > 0 && state.score === total;

  el.resultsScore.textContent = isSurvival ? "0 correct" : `0/${total}`;
  animateCountUp(state.score, (v) => {
    el.resultsScore.textContent = isSurvival ? `${v} correct` : `${v}/${total}`;
  });

  if (isSurvival) {
    el.resultsStars.classList.add("hidden");
    el.resultsStars.innerHTML = "";
    el.resultsSubtitle.textContent = survivalSubtitle(state.lives, isNewBest);
    renderSurvivalResultsStats(state.score, updatedStats, isNewBest, isNewStreakRecord);
  } else {
    el.resultsStars.classList.remove("hidden");
    revealResultsStars(state.score, total);
    el.resultsSubtitle.textContent = subtitleFor(state.score, total);
    renderResultsStats(state.score, total, priorStats, updatedStats, isNewBest, isNewStreakRecord);
  }
  renderResultsCategoryBreakdown(state.answers);
  renderResultsDaily(updatedStats.daily);

  if (isPerfect || isNewBest || isNewStreakRecord) confettiBurst();

  el.resultsReview.innerHTML = "";
  const reportedIds = loadReportedIds();
  for (const a of state.answers) {
    const item = document.createElement("div");
    item.className = "review-item";

    const optionsList = document.createElement("ul");
    optionsList.className = "review-options";
    for (const opt of a.options) {
      const li = document.createElement("li");
      const isCorrect = opt === a.correctAnswer;
      const isSelected = opt === a.selected;
      let cls = "review-option";
      let prefix = "";
      if (isCorrect) {
        cls += " right";
        prefix = "✓ ";
      } else if (isSelected) {
        cls += " wrong";
        prefix = "✗ ";
      }
      li.className = cls;
      li.textContent = `${prefix}${opt}`;
      optionsList.appendChild(li);
    }

    const questionEl = document.createElement("p");
    questionEl.className = "review-question";
    questionEl.tabIndex = -1; // focus target after a report, since the 👎 disables itself
    questionEl.textContent = a.question;
    const questionRow = document.createElement("div");
    questionRow.className = "review-question-row";
    questionRow.appendChild(questionEl);
    // Every answer carries its question id (StorageLogic.round fills it in for old saves).
    const reportBtn = document.createElement("button");
    reportBtn.type = "button";
    reportBtn.className = "report-btn";
    setReportButtonState(reportBtn, reportedIds.has(a.id));
    reportBtn.addEventListener("click", async () => {
      const saved = await openFeedbackSheet({
        // a.options is the shuffled display order; the canonical order isn't
        // kept on answers, and the snapshot doesn't need it.
        question: { id: a.id, category: a.category, question: a.question, options: a.options, answer: a.correctAnswer },
        selected: a.selected,
        context: "results",
      });
      if (!saved) return;
      setReportButtonState(reportBtn, true);
      questionEl.focus();
    });
    questionRow.appendChild(reportBtn);
    item.appendChild(questionRow);
    item.appendChild(optionsList);
    el.resultsReview.appendChild(item);
  }

  showScreen("results");
}

// The Daily Challenge's share card on the results screen, and the Play Again
// button turned into Share (a daily can't be replayed).
function renderResultsDaily(daily) {
  if (!state.daily) {
    el.resultsDaily.classList.add("hidden");
    el.playAgainBtn.textContent = "Play Again";
    return;
  }
  const results = state.answers.map((a) => (a.wasCorrect ? "1" : "0")).join("");
  const streak = Math.max(1, currentDailyStreak(daily, state.daily));
  const extended = streak > 1;
  el.resultsDaily.innerHTML = `
    <p class="settings-label">Daily Challenge #${dailyNumber(state.daily)}</p>
    <p class="daily-grid daily-grid-large" aria-hidden="true">${dailyGridText(results)}</p>
    <div class="stats-row"><span>Daily streak</span><span class="stats-value">🔥 ${streak} ${streak === 1 ? "day" : "days"}</span></div>
    <div class="stats-row"><span>Best daily streak</span><span class="stats-value">${Math.max(streak, daily.bestStreak)}</span></div>
    ${extended ? `<p class="stats-delta up">Streak extended! Come back tomorrow.</p>` : `<p class="stats-delta">A new challenge unlocks in ${timeUntilTomorrow()}.</p>`}
  `;
  el.resultsDaily.classList.remove("hidden");
  el.playAgainBtn.textContent = "Share Result";
}

function renderResultsStats(score, total, prior, updated, isNewBest, isNewStreakRecord) {
  const pct = total > 0 ? Math.round((score / total) * 100) : 0;
  const priorAvgPct = prior.gamesPlayed > 0 && prior.totalQuestions > 0
    ? Math.round((prior.totalCorrect / prior.totalQuestions) * 100)
    : null;
  const gameWord = updated.gamesPlayed === 1 ? "game" : "games";

  let deltaHtml = "";
  if (priorAvgPct === null) {
    deltaHtml = `<p class="stats-delta">This is your first recorded game.</p>`;
  } else {
    const diff = pct - priorAvgPct;
    const cls = diff > 0 ? "up" : diff < 0 ? "down" : "";
    const diffText = diff === 0
      ? "Right at your previous average."
      : diff > 0
        ? `${diff} pts above your previous average.`
        : `${Math.abs(diff)} pts below your previous average.`;
    deltaHtml = `<p class="stats-delta ${cls}">${diffText}</p>`;
  }
  if (isNewBest) {
    deltaHtml += `<p class="stats-delta up">New best score!</p>`;
  }
  if (isNewStreakRecord) {
    deltaHtml += `<p class="stats-delta up">New streak record!</p>`;
  }

  el.resultsStats.innerHTML = `
    <div class="stats-row"><span>This game</span><span class="stats-value">${pct}%</span></div>
    ${priorAvgPct === null ? "" : `<div class="stats-row"><span>Previous average</span><span class="stats-value">${priorAvgPct}%</span></div>`}
    <div class="stats-row"><span>Longest streak</span><span class="stats-value">🔥 ${state.bestStreak}</span></div>
    <div class="stats-row"><span>Games played</span><span class="stats-value">${updated.gamesPlayed} ${gameWord}</span></div>
    ${deltaHtml}
  `;
}

function subtitleFor(score, total) {
  const pct = score / total;
  if (pct === 1) return "Perfect score!";
  if (pct >= 0.8) return "Great job!";
  if (pct >= 0.5) return "Not bad!";
  return "Room to improve — play again!";
}

// Survival has no fixed total to compute a percentage against, so its
// subtitle is framed around lives/best-score instead of subtitleFor's pct
// thresholds.
function survivalSubtitle(livesLeft, isNewBest) {
  if (isNewBest) return "New personal best!";
  // Lives left means the run's whole question pool (capped at
  // SURVIVAL_POOL_CAP, possibly mixed categories) was answered.
  if (livesLeft > 0) return "You survived every question in the run!";
  return "Out of lives — play again!";
}

function renderSurvivalResultsStats(score, updated, isNewBest, isNewStreakRecord) {
  let deltaHtml = "";
  if (isNewBest) deltaHtml += `<p class="stats-delta up">New best score!</p>`;
  if (isNewStreakRecord) deltaHtml += `<p class="stats-delta up">New streak record!</p>`;

  const livesHtml = state.lives > 0
    ? "❤️".repeat(state.lives)
    : "💀";

  el.resultsStats.innerHTML = `
    <div class="stats-row"><span>This run</span><span class="stats-value">${score} correct</span></div>
    <div class="stats-row"><span>Your best (Survival)</span><span class="stats-value">${updated.bestSurvivalScore}</span></div>
    <div class="stats-row"><span>Longest streak</span><span class="stats-value">🔥 ${state.bestStreak}</span></div>
    <div class="stats-row"><span>Lives remaining</span><span class="stats-value">${livesHtml}</span></div>
    ${deltaHtml}
  `;
}

el.playAgainBtn.addEventListener("click", () => {
  if (state.daily) {
    const results = state.answers.map((a) => (a.wasCorrect ? "1" : "0")).join("");
    const streak = Math.max(1, currentDailyStreak(loadStats().daily, state.daily));
    shareDaily(el.playAgainBtn, dailyShareText(state.daily, results, streak));
    return;
  }
  const settings = state.roundSettings || state.settings;
  withLoaded(el.playAgainBtn, state.currentCategories, () => startRound(state.currentCategories, settings));
});
el.chooseCategoryBtn.addEventListener("click", () => showScreen("categories"));

async function loadVersion() {
  try {
    const res = await fetch("version.json");
    const data = await res.json();
    el.appVersion.textContent = `v${data.build}`;
    state.appBuild = Number(data.build) || 0;
  } catch (e) {
    // non-critical — just don't show a version number
  }
}

// A reload on a non-root screen comes back on the depth-1 entry, with the
// root entry still behind it. Step back onto that root instead of relabelling
// this entry as a second root (which made Back from home need an extra press
// to leave the app).
try {
  if (historyDepth() > 0) {
    ignoreNextPop = true;
    history.back();
  } else history.replaceState({ depth: 0, screen: "categories" }, "");
} catch (e) {
  // history API unavailable — Back just won't be intercepted
}

loadVersion();
async function initializeApp() {
  await restoreStorageMirrors();
  await migrateLegacyStorage();
  Object.assign(prefs, loadPrefs());
  applyTheme();
  renderPrefsRow();
  loadCategories();
  renderStatsSummary();
  renderFeedbackPending();
  flushFeedback();
}
initializeApp();
window.addEventListener("online", flushFeedback);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  flushFeedback();
  // The app may have been left open across midnight.
  if (currentScreen === "categories") renderDailyCard();
});

// A new build installs in the background and then *waits* (sw.js no longer
// calls skipWaiting on its own), so the running session keeps a consistent
// set of files. This toast offers a reload to switch over; ignoring it is
// fine — the new version activates by itself the next time the app is
// opened fresh. Reloading mid-round is safe: the round is checkpointed to
// localStorage and offered for resume on the next launch.
function showUpdateToast(registration) {
  const waiting = registration.waiting;
  if (!waiting) return;
  el.updateToast.classList.remove("hidden");
  el.updateReloadBtn.onclick = () => {
    el.updateReloadBtn.disabled = true;
    el.updateReloadBtn.textContent = "Updating…";
    waiting.postMessage({ type: "SKIP_WAITING" });
  };
  el.updateDismissBtn.onclick = () => el.updateToast.classList.add("hidden");
}

let offlineRegistration = null;
let offlineWasReady = false;

function renderOfflineStatus(info) {
  const status = document.getElementById("offline-status");
  const retry = document.getElementById("offline-retry-btn");
  retry.disabled = false;
  retry.classList.toggle("hidden", info.status !== "failed");
  if (info.status === "ready") {
    offlineWasReady = true;
    status.textContent = "Ready to play offline";
  } else if (info.status === "downloading") {
    status.textContent = `${offlineWasReady ? "Updating offline copy" : "Downloading for offline play"}${info.total ? `: ${info.completed} of ${info.total} files` : "…"}`;
  } else if (info.status === "failed") {
    if (!info.updateFailed) offlineWasReady = false;
    status.textContent = offlineWasReady && info.updateFailed
      ? "Your offline copy is ready. The latest download failed; retry when connected."
      : "Offline download isn't complete. Connect to the internet and retry before travelling.";
  } else status.textContent = "Checking offline availability…";
}

// Resolves with the worker's OFFLINE_STATUS message, or a "failed" status if
// it doesn't answer within 5s.
function askOfflineStatus(worker) {
  if (!worker) return Promise.resolve({ status: "failed" });
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve({ status: "failed" });
    }, 5000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    worker.postMessage({ type: "GET_OFFLINE_STATUS" }, [channel.port2]);
  });
}

async function queryOfflineStatus(worker) {
  renderOfflineStatus(await askOfflineStatus(worker));
}

function watchOfflineWorker(worker, registration) {
  if (!worker || worker.offlineWatched) return;
  worker.offlineWatched = true;
  renderOfflineStatus({ status: "downloading" });
  worker.addEventListener("statechange", () => {
    if (worker.state === "installed") {
      queryOfflineStatus(worker);
      if (navigator.serviceWorker.controller) showUpdateToast(registration);
    } else if (worker.state === "redundant") renderOfflineStatus({ status: "failed", updateFailed: !!registration.active });
    else if (worker.state === "activated") queryOfflineStatus(worker);
  });
}

async function setupOffline(retry = false) {
  if (!("serviceWorker" in navigator)) {
    document.getElementById("offline-status").textContent = "Offline installation isn't supported in this browser. You can play while connected.";
    return;
  }
  renderOfflineStatus({ status: "checking" });
  try {
    const registration = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    offlineRegistration = registration;
    registration.addEventListener("updatefound", () => watchOfflineWorker(registration.installing, registration));
    if (retry) await registration.update();
    if (registration.installing) watchOfflineWorker(registration.installing, registration);
    else if (registration.waiting) {
      queryOfflineStatus(registration.waiting);
      showUpdateToast(registration);
    } else if (registration.active) {
      // A retry's register()/update() can install and activate a worker so
      // fast (files from the interrupted attempt are reused) that it's already
      // active here, with a complete cache. Only repair a cache that needs it.
      const info = retry ? await askOfflineStatus(registration.active) : null;
      if (info && info.status === "failed") {
        renderOfflineStatus({ status: "downloading" });
        registration.active.postMessage({ type: "REPAIR_OFFLINE_CACHE" });
      } else if (info) renderOfflineStatus(info);
      else queryOfflineStatus(registration.active);
    } else renderOfflineStatus({ status: "failed" });
  } catch (e) { renderOfflineStatus({ status: "failed" }); }
}

document.getElementById("offline-retry-btn").onclick = () => setupOffline(true);
if ("serviceWorker" in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.data && event.data.type === "OFFLINE_STATUS") renderOfflineStatus({
      ...event.data,
      updateFailed: event.data.status === "failed" && !!(offlineRegistration && offlineRegistration.active && event.source !== offlineRegistration.active),
    });
  });
  // A page that loaded under a worker and then gets a new one without asking
  // (another tab pressed "Update now") is still running the old app.js
  // against the new cache: offer a reload. The first install's claim() also
  // fires controllerchange, but that page had no controller to begin with.
  const startedControlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    if (el.updateReloadBtn.disabled) {
      reloading = true;
      window.location.reload();
      return;
    }
    queryOfflineStatus(navigator.serviceWorker.controller);
    if (!startedControlled) return;
    el.updateToast.querySelector(".update-toast-text").textContent = "Updated in another tab. Reload to use the new version.";
    el.updateToast.classList.remove("hidden");
    el.updateReloadBtn.textContent = "Reload";
    el.updateReloadBtn.onclick = () => {
      reloading = true;
      el.updateReloadBtn.disabled = true;
      window.location.reload();
    };
    el.updateDismissBtn.onclick = () => el.updateToast.classList.add("hidden");
  });
}
if (document.readyState === "complete") setupOffline();
else window.addEventListener("load", () => setupOffline());

window.addEventListener("storage", event => {
  if (event.key === STATS_KEY && currentScreen === "categories") {
    renderStatsSummary();
    renderCategoryCounts();
  }
  if (event.key === FEEDBACK_QUEUE_KEY || event.key === FEEDBACK_REPORTED_KEY || event.key === FEEDBACK_NO_IDEA_KEY) {
    renderFeedbackPending();
    if (currentScreen === "quiz") {
      const q = state.roundQuestions[state.currentIndex];
      if (q) {
        setReportButtonState(el.reportBtn, loadReportedIds().has(q.id));
        setNoIdeaButtonState(loadReportedIds(true).has(q.id));
      }
    }
  }
  if (event.key === PREFS_KEY) { Object.assign(prefs, loadPrefs()); applyTheme(); renderPrefsRow(); }
});
