const STORAGE_KEY = "mul_game_state_v1";

/** @typedef {{a:number,b:number,answer:number,key:string}} Problem */

function clampInt(n, min, max) {
  const x = Number.parseInt(String(n), 10);
  if (Number.isNaN(x)) return min;
  return Math.min(max, Math.max(min, x));
}

function nowMs() {
  return performance?.now ? performance.now() : Date.now();
}

function vib(ms = 20) {
  try {
    if (state.settings.haptic && navigator.vibrate) navigator.vibrate(ms);
  } catch {
    // ignore
  }
}

function beep(type = "ok") {
  if (!state.settings.sound) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = type === "ok" ? 740 : 220;
    g.gain.value = 0.05;
    o.connect(g);
    g.connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.07);
    setTimeout(() => ctx.close?.(), 120);
  } catch {
    // ignore
  }
}

function defaultState() {
  return {
    settings: {
      minFactor: 2,
      maxFactor: 9,
      policy: "adaptive", // adaptive | uniform | table
      fixedTable: 7,
      commutative: true,
      timedSeconds: 60,
      sound: false,
      haptic: true
    },
    stats: {
      total: 0,
      correct: 0,
      streak: 0,
      bestStreak: 0
    },
    wrong: {
      // key: { a,b, wrongCount, lastWrongAt }
      items: {}
    },
    lastProblem: null
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const merged = defaultState();
    // shallow merge with safeguards
    merged.settings = { ...merged.settings, ...(parsed.settings || {}) };
    merged.stats = { ...merged.stats, ...(parsed.stats || {}) };
    merged.wrong = { ...merged.wrong, ...(parsed.wrong || {}) };
    if (!merged.wrong.items || typeof merged.wrong.items !== "object") merged.wrong.items = {};
    merged.lastProblem = parsed.lastProblem || null;

    merged.settings.minFactor = clampInt(merged.settings.minFactor, 0, 19);
    merged.settings.maxFactor = clampInt(merged.settings.maxFactor, 0, 19);
    if (merged.settings.minFactor > merged.settings.maxFactor) {
      const t = merged.settings.minFactor;
      merged.settings.minFactor = merged.settings.maxFactor;
      merged.settings.maxFactor = t;
    }
    merged.settings.fixedTable = clampInt(merged.settings.fixedTable, 0, 19);
    merged.settings.timedSeconds = clampInt(merged.settings.timedSeconds, 10, 300);

    return merged;
  } catch {
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function makeKey(a, b) {
  return `${a}x${b}`;
}

function makeProblem(a, b) {
  return { a, b, answer: a * b, key: makeKey(a, b) };
}

function allPairs(minF, maxF, commutative) {
  const pairs = [];
  for (let a = minF; a <= maxF; a++) {
    for (let b = minF; b <= maxF; b++) {
      if (!commutative && a > b) continue;
      pairs.push([a, b]);
    }
  }
  return pairs;
}

function randomChoice(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function weightedChoice(items, weightFn) {
  let sum = 0;
  const weights = items.map((x) => {
    const w = Math.max(0, weightFn(x));
    sum += w;
    return w;
  });
  if (sum <= 0) return items[0];
  let r = Math.random() * sum;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

function pickNextProblem({ preferWrong = true } = {}) {
  const s = state.settings;
  const minF = clampInt(s.minFactor, 0, 19);
  const maxF = clampInt(s.maxFactor, 0, 19);

  let candidates = [];

  if (s.policy === "table") {
    const t = clampInt(s.fixedTable, minF, maxF);
    for (let b = minF; b <= maxF; b++) {
      candidates.push([t, b]);
      if (s.commutative && b !== t) candidates.push([b, t]);
    }
  } else {
    candidates = allPairs(minF, maxF, s.commutative);
  }

  if (candidates.length === 0) candidates = [[2, 2]];

  const wrongKeys = state.wrong.items;

  // adaptive: increase probability for wrong/forgotten pairs
  if (s.policy === "adaptive" && preferWrong) {
    const chosen = weightedChoice(candidates, ([a, b]) => {
      const k = makeKey(a, b);
      const item = wrongKeys[k];
      const wrongCount = item?.wrongCount ?? 0;
      const age = item?.lastWrongAt ? (Date.now() - item.lastWrongAt) / 3600000 : 9999;
      // wrongCount boosts heavily; age decays slowly so recent wrongs are still prioritized
      const wrongBoost = wrongCount > 0 ? 1 + wrongCount * 2.2 : 1;
      const ageBoost = wrongCount > 0 ? 1 + Math.max(0, 12 - age) / 12 : 1;
      return wrongBoost * ageBoost;
    });
    const [a, b] = chosen;
    return makeProblem(a, b);
  }

  // uniform random
  const [a, b] = randomChoice(candidates);
  return makeProblem(a, b);
}

function formatExpr(p) {
  return `${p.a} × ${p.b}`;
}

function setText(el, text) {
  el.textContent = text;
}

function setFeedback(el, kind, text) {
  el.classList.remove("good", "bad");
  if (kind) el.classList.add(kind);
  setText(el, text);
}

function updateStatsPill() {
  const { total, correct, streak } = state.stats;
  const acc = total > 0 ? Math.round((correct / total) * 100) : 0;
  setText(ui.statsPill, `连对 ${streak} · 正确率 ${acc}%`);
}

function recordWrong(p) {
  const k = p.key;
  const old = state.wrong.items[k];
  state.wrong.items[k] = {
    a: p.a,
    b: p.b,
    wrongCount: (old?.wrongCount ?? 0) + 1,
    lastWrongAt: Date.now()
  };
}

function recordCorrect(p) {
  const k = p.key;
  const old = state.wrong.items[k];
  if (!old) return;
  // 回答正确时不立即删除：逐步降低权重，让它“淡出”
  const next = Math.max(0, (old.wrongCount ?? 0) - 1);
  if (next <= 0) {
    delete state.wrong.items[k];
  } else {
    state.wrong.items[k] = { ...old, wrongCount: next };
  }
}

function renderWrongList() {
  const entries = Object.entries(state.wrong.items)
    .map(([key, v]) => ({ key, ...v }))
    .sort((a, b) => (b.wrongCount ?? 0) - (a.wrongCount ?? 0) || (b.lastWrongAt ?? 0) - (a.lastWrongAt ?? 0));

  setText(ui.wrongSummary, `错题 ${entries.length}`);
  ui.wrongList.innerHTML = "";

  if (entries.length === 0) {
    const div = document.createElement("div");
    div.className = "pill";
    div.style.textAlign = "center";
    div.style.width = "100%";
    div.textContent = "暂无错题，继续保持！";
    ui.wrongList.appendChild(div);
    return;
  }

  for (const e of entries) {
    const item = document.createElement("div");
    item.className = "wrong-item";

    const left = document.createElement("div");
    const expr = document.createElement("div");
    expr.className = "expr";
    expr.textContent = `${e.a} × ${e.b} = ${e.a * e.b}`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `错 ${e.wrongCount} 次`;
    left.appendChild(expr);
    left.appendChild(meta);

    const btn = document.createElement("button");
    btn.className = "ghost";
    btn.textContent = "练这题";
    btn.addEventListener("click", () => {
      switchTab("practice");
      startPractice(makeProblem(e.a, e.b));
      vib(12);
    });

    item.appendChild(left);
    item.appendChild(btn);
    ui.wrongList.appendChild(item);
  }
}

function buildKeypad(container, { onKey }) {
  container.innerHTML = "";
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "←", "0", "确定"];
  for (const k of keys) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = k;
    if (k === "←") b.classList.add("secondary");
    if (k === "确定") b.classList.add("secondary");
    b.addEventListener("click", () => onKey(k));
    container.appendChild(b);
  }
}

function normalizeNumberInput(s) {
  const t = String(s).trim();
  if (t === "") return null;
  const n = Number.parseInt(t, 10);
  if (Number.isNaN(n)) return null;
  return n;
}

function setProblemText(questionEl, p) {
  questionEl.textContent = `${formatExpr(p)} = ?`;
}

function clearInput(inputEl) {
  inputEl.value = "";
}

function focusInput(inputEl) {
  try {
    inputEl.focus({ preventScroll: true });
  } catch {
    inputEl.focus();
  }
}

// ----------------- Practice -----------------

let currentPractice = null;
let lastRevealAt = 0;

function startPractice(p = null) {
  currentPractice = p || pickNextProblem();
  state.lastProblem = currentPractice;
  saveState();

  setProblemText(ui.question, currentPractice);
  setFeedback(ui.feedback, null, "");
  clearInput(ui.answerInput);
  focusInput(ui.answerInput);
}

function submitPractice() {
  if (!currentPractice) startPractice();

  const n = normalizeNumberInput(ui.answerInput.value);
  if (n === null) {
    setFeedback(ui.feedback, null, "请输入数字答案");
    vib(10);
    return;
  }

  state.stats.total += 1;

  if (n === currentPractice.answer) {
    state.stats.correct += 1;
    state.stats.streak += 1;
    state.stats.bestStreak = Math.max(state.stats.bestStreak, state.stats.streak);
    recordCorrect(currentPractice);
    setFeedback(ui.feedback, "good", `正确！ ${formatExpr(currentPractice)} = ${currentPractice.answer}`);
    beep("ok");
    vib(18);
    updateStatsPill();
    renderWrongList();
    saveState();
    // 下一题
    setTimeout(() => startPractice(), 220);
  } else {
    state.stats.streak = 0;
    recordWrong(currentPractice);
    setFeedback(ui.feedback, "bad", `不对哦：${formatExpr(currentPractice)} = ${currentPractice.answer}`);
    beep("bad");
    vib(35);
    updateStatsPill();
    renderWrongList();
    saveState();
  }
}

function revealPractice() {
  if (!currentPractice) startPractice();
  const t = Date.now();
  // 防止频繁误触
  if (t - lastRevealAt < 300) return;
  lastRevealAt = t;
  setFeedback(ui.feedback, null, `提示：${formatExpr(currentPractice)} = ${currentPractice.answer}`);
  vib(10);
}

function skipPractice() {
  state.stats.streak = 0;
  updateStatsPill();
  setFeedback(ui.feedback, null, "已跳过");
  vib(10);
  startPractice();
}

// ----------------- Timed -----------------

let timed = {
  running: false,
  endsAt: 0,
  timerId: null,
  current: null,
  score: 0
};

function timedSetRunning(r) {
  timed.running = r;
  ui.startTimedBtn.disabled = r;
  ui.stopTimedBtn.disabled = !r;
  ui.timedAnswerInput.disabled = !r;
  ui.timedSubmitBtn.disabled = !r;
}

function timedTick() {
  const leftMs = Math.max(0, timed.endsAt - Date.now());
  const leftSec = Math.ceil(leftMs / 1000);
  setText(ui.timeLeft, String(leftSec));
  if (leftMs <= 0) stopTimed(true);
}

function startTimed() {
  const seconds = clampInt(state.settings.timedSeconds, 10, 300);
  timed.score = 0;
  setText(ui.roundScore, "0");
  setFeedback(ui.timedFeedback, null, "" );

  timed.endsAt = Date.now() + seconds * 1000;
  timed.current = pickNextProblem();
  setProblemText(ui.timedQuestion, timed.current);
  clearInput(ui.timedAnswerInput);
  focusInput(ui.timedAnswerInput);

  timedSetRunning(true);
  timedTick();
  timed.timerId = setInterval(timedTick, 200);
}

function stopTimed(finished = false) {
  if (timed.timerId) clearInterval(timed.timerId);
  timed.timerId = null;
  timedSetRunning(false);

  if (finished) {
    setFeedback(ui.timedFeedback, null, `本轮结束：得分 ${timed.score}`);
    vib(20);
  }
}

function submitTimed() {
  if (!timed.running) {
    setFeedback(ui.timedFeedback, null, "请先开始本轮" );
    vib(10);
    return;
  }
  const n = normalizeNumberInput(ui.timedAnswerInput.value);
  if (n === null) {
    setFeedback(ui.timedFeedback, null, "请输入数字答案" );
    vib(10);
    return;
  }

  state.stats.total += 1;

  if (n === timed.current.answer) {
    state.stats.correct += 1;
    state.stats.streak += 1;
    state.stats.bestStreak = Math.max(state.stats.bestStreak, state.stats.streak);
    recordCorrect(timed.current);

    timed.score += 1;
    setText(ui.roundScore, String(timed.score));
    setFeedback(ui.timedFeedback, "good", "正确！" );
    beep("ok");
    vib(14);

    timed.current = pickNextProblem();
    setProblemText(ui.timedQuestion, timed.current);
    clearInput(ui.timedAnswerInput);

  } else {
    state.stats.streak = 0;
    recordWrong(timed.current);
    setFeedback(ui.timedFeedback, "bad", `不对：答案 ${timed.current.answer}` );
    beep("bad");
    vib(28);
  }

  updateStatsPill();
  renderWrongList();
  saveState();
}

// ----------------- Tabs & Settings -----------------

function switchTab(name) {
  const tabs = {
    practice: ui.tabPractice,
    timed: ui.tabTimed,
    wrong: ui.tabWrong
  };
  for (const [k, btn] of Object.entries(tabs)) {
    btn.setAttribute("aria-selected", k === name ? "true" : "false");
  }
  ui.panelPractice.classList.toggle("hidden", name !== "practice");
  ui.panelTimed.classList.toggle("hidden", name !== "timed");
  ui.panelWrong.classList.toggle("hidden", name !== "wrong");

  if (name === "practice") focusInput(ui.answerInput);
  if (name === "timed") focusInput(ui.timedAnswerInput);
}

function syncSettingsUI() {
  const s = state.settings;
  ui.minFactor.value = String(s.minFactor);
  ui.maxFactor.value = String(s.maxFactor);
  for (const r of ui.policyRadios) r.checked = r.value === s.policy;
  ui.fixedTable.value = String(s.fixedTable);
  ui.timedSeconds.value = String(s.timedSeconds);
  ui.commutative.checked = !!s.commutative;
  ui.sound.checked = !!s.sound;
  ui.haptic.checked = !!s.haptic;

  ui.tableField.style.display = s.policy === "table" ? "block" : "none";
}

function readSettingsFromUI() {
  const minFactor = clampInt(ui.minFactor.value, 0, 19);
  const maxFactor = clampInt(ui.maxFactor.value, 0, 19);
  const policy = ui.policyRadios.find((r) => r.checked)?.value || "adaptive";
  const fixedTable = clampInt(ui.fixedTable.value, 0, 19);
  const timedSeconds = clampInt(ui.timedSeconds.value, 10, 300);

  const s = {
    minFactor: Math.min(minFactor, maxFactor),
    maxFactor: Math.max(minFactor, maxFactor),
    policy,
    fixedTable,
    timedSeconds,
    commutative: !!ui.commutative.checked,
    sound: !!ui.sound.checked,
    haptic: !!ui.haptic.checked
  };
  state.settings = s;
}

function resetStats() {
  state.stats = defaultState().stats;
  updateStatsPill();
  saveState();
  vib(14);
}

function practiceWrongSet() {
  const entries = Object.values(state.wrong.items)
    .sort((a, b) => (b.wrongCount ?? 0) - (a.wrongCount ?? 0) || (b.lastWrongAt ?? 0) - (a.lastWrongAt ?? 0));
  if (entries.length === 0) {
    setFeedback(ui.feedback, null, "暂无错题" );
    switchTab("practice");
    startPractice();
    return;
  }
  const top = entries[0];
  switchTab("practice");
  startPractice(makeProblem(top.a, top.b));
}

function clearWrong() {
  state.wrong.items = {};
  renderWrongList();
  saveState();
  vib(18);
}

// ----------------- Service worker -----------------

async function registerSW() {
  try {
    if (!("serviceWorker" in navigator)) return;
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  } catch {
    // ignore
  }
}

// ----------------- Bootstrap -----------------

const ui = {
  subtitle: document.getElementById("subtitle"),
  openSettings: document.getElementById("openSettings"),

  tabPractice: document.getElementById("tabPractice"),
  tabTimed: document.getElementById("tabTimed"),
  tabWrong: document.getElementById("tabWrong"),

  panelPractice: document.getElementById("panelPractice"),
  panelTimed: document.getElementById("panelTimed"),
  panelWrong: document.getElementById("panelWrong"),

  statsPill: document.getElementById("statsPill"),

  question: document.getElementById("question"),
  answerInput: document.getElementById("answerInput"),
  submitBtn: document.getElementById("submitBtn"),
  feedback: document.getElementById("feedback"),
  keypad: document.getElementById("keypad"),
  skipBtn: document.getElementById("skipBtn"),
  revealBtn: document.getElementById("revealBtn"),
  newBtn: document.getElementById("newBtn"),

  timeLeft: document.getElementById("timeLeft"),
  roundScore: document.getElementById("roundScore"),
  timedQuestion: document.getElementById("timedQuestion"),
  timedAnswerInput: document.getElementById("timedAnswerInput"),
  timedSubmitBtn: document.getElementById("timedSubmitBtn"),
  timedFeedback: document.getElementById("timedFeedback"),
  timedKeypad: document.getElementById("timedKeypad"),
  startTimedBtn: document.getElementById("startTimedBtn"),
  stopTimedBtn: document.getElementById("stopTimedBtn"),

  wrongSummary: document.getElementById("wrongSummary"),
  wrongList: document.getElementById("wrongList"),
  practiceWrongBtn: document.getElementById("practiceWrongBtn"),
  clearWrongBtn: document.getElementById("clearWrongBtn"),

  settingsModal: document.getElementById("settingsModal"),
  minFactor: document.getElementById("minFactor"),
  maxFactor: document.getElementById("maxFactor"),
  fixedTable: document.getElementById("fixedTable"),
  timedSeconds: document.getElementById("timedSeconds"),
  commutative: document.getElementById("commutative"),
  sound: document.getElementById("sound"),
  haptic: document.getElementById("haptic"),
  tableField: document.getElementById("tableField"),
  resetStatsBtn: document.getElementById("resetStatsBtn"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  get policyRadios() {
    return Array.from(document.querySelectorAll('input[name="policy"]'));
  }
};

let state = loadState();

buildKeypad(ui.keypad, {
  onKey: (k) => {
    if (k === "确定") return submitPractice();
    if (k === "←") {
      ui.answerInput.value = ui.answerInput.value.slice(0, -1);
      vib(8);
      return;
    }
    ui.answerInput.value += k;
    vib(6);
  }
});

buildKeypad(ui.timedKeypad, {
  onKey: (k) => {
    if (k === "确定") return submitTimed();
    if (k === "←") {
      ui.timedAnswerInput.value = ui.timedAnswerInput.value.slice(0, -1);
      vib(8);
      return;
    }
    ui.timedAnswerInput.value += k;
    vib(6);
  }
});

ui.submitBtn.addEventListener("click", submitPractice);
ui.answerInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitPractice();
});
ui.skipBtn.addEventListener("click", skipPractice);
ui.revealBtn.addEventListener("click", revealPractice);
ui.newBtn.addEventListener("click", () => startPractice());

ui.timedSubmitBtn.addEventListener("click", submitTimed);
ui.timedAnswerInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitTimed();
});
ui.startTimedBtn.addEventListener("click", startTimed);
ui.stopTimedBtn.addEventListener("click", () => stopTimed(true));

ui.tabPractice.addEventListener("click", () => switchTab("practice"));
ui.tabTimed.addEventListener("click", () => switchTab("timed"));
ui.tabWrong.addEventListener("click", () => { renderWrongList(); switchTab("wrong"); });

ui.openSettings.addEventListener("click", () => {
  syncSettingsUI();
  ui.settingsModal.showModal();
});

for (const r of ui.policyRadios) {
  r.addEventListener("change", () => {
    ui.tableField.style.display = r.value === "table" && r.checked ? "block" : ui.tableField.style.display;
    const chosen = ui.policyRadios.find((x) => x.checked)?.value;
    ui.tableField.style.display = chosen === "table" ? "block" : "none";
  });
}

ui.saveSettingsBtn.addEventListener("click", (e) => {
  e.preventDefault();
  readSettingsFromUI();
  saveState();
  ui.settingsModal.close();
  vib(16);
  startPractice();
});

ui.resetStatsBtn.addEventListener("click", (e) => {
  e.preventDefault();
  resetStats();
});

ui.practiceWrongBtn.addEventListener("click", practiceWrongSet);
ui.clearWrongBtn.addEventListener("click", clearWrong);

// init
updateStatsPill();
renderWrongList();
startPractice(state.lastProblem ? makeProblem(state.lastProblem.a, state.lastProblem.b) : null);

// timed initial state
ui.stopTimedBtn.disabled = true;
ui.timedAnswerInput.disabled = true;
ui.timedSubmitBtn.disabled = true;

registerSW();

// prevent iOS double-tap zoom on buttons while keeping accessibility
let lastTouchEnd = 0;
document.addEventListener("touchend", (e) => {
  const now = Date.now();
  if (now - lastTouchEnd <= 300) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
