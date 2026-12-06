/* 纸伴 · 简化版 —— 只有两个界面：
     ① 读：一句话 + 三个大按钮
     ② 全部：所有功能都在这一个列表里向内展开
   功能与后端和完整版完全一致，只是界面被压到最少。 */

import { api, isNetworkError } from "./lib/api.js";
import "./lib/gesture-engine.js";
import {
  state,
  boot,
  subscribe,
  findBook,
  currentLines,
  openPage,
  setLine,
  setProgress,
  persistSettings,
  createBook,
  ensureDemoBook,
  refreshNotes,
  createNote,
  deleteNote,
  updateNote,
  deleteBook,
  refreshStats,
  refreshBooks,
  exportData,
  importData,
  clearAllData,
} from "./lib/store.js";
import * as voice from "./lib/voice.js";
import * as input from "./lib/input.js";
import * as autoscan from "./lib/autoscan.js";
import * as devices from "./lib/devices.js";
import {
  $,
  el,
  toast,
  openDialog,
  confirmDialog,
  vibrate,
  screenReaderSay,
} from "./lib/ui.js";

/* -------------------------------------------------------------------------- */
/* 状态                                                                        */
/* -------------------------------------------------------------------------- */

let currentScreen = "read";
let bookId = null;
let bookTitle = "";
let pageNumber = 1;
let lineIndex = 0;
let lines = [];
let speaking = false;
let paused = false;
let playToken = 0;
let autoOn = false;
let cameraStream = null;
let pairingPhase = "idle";
let pairingDeviceId = null;
let pairingTimer = null;
let pageRotation = 0;
let pageLines = [];
const GESTURE_ECHO_KEY = "paperpal.v2.gestureEcho";
const gesture = {
  on: false,
  loading: false,
  engine: null,
  stream: null,
  wordEcho: (() => {
    try {
      return localStorage.getItem(GESTURE_ECHO_KEY) === "1";
    } catch {
      return false;
    }
  })(),
  pausedByGesture: false,
  lastSelection: "",
  lastMoveAt: 0,
  handsPromise: null,
  sensitivity: (() => {
    try {
      const saved = localStorage.getItem("paperpal.v2.gestureSensitivity");
      return saved === "low" || saved === "high" ? saved : "mid";
    } catch {
      return "mid";
    }
  })(),
  tracker: { samples: [], lastSwipeAt: 0, hold: null, holdArmed: true, lastPalm: null, lastSeenAt: 0 },
};

const pointer = {
  on: false,
  loading: false,
  stream: null,
  video: null,
  hands: null,
  map: null,
  unit: (() => {
    try {
      const saved = localStorage.getItem("paperpal.v2.pointerUnit");
      return saved === "word" || saved === "line" ? saved : "char";
    } catch {
      return "char";
    }
  })(),
  lastKey: "",
  stableAt: 0,
  lastSpeakAt: 0,
  loopTimer: 0,
  scanning: false,
  lastScanAt: 0,
  noHandSince: 0,
  autoRescan: (() => {
    try {
      return localStorage.getItem("paperpal.v2.pointerAuto") !== "0";
    } catch {
      return true;
    }
  })(),
};
const LAYOUT_KEY = "paperpal.v2.layout";
let pageLayout = (() => {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "columns" ? "columns" : "none";
  } catch {
    return "none";
  }
})();

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

const statusEl = () => $("#status");

function setStatus(text, { speak = false } = {}) {
  const node = statusEl();
  if (node && text) node.textContent = text;
  if (speak && text) announce(text);
}

function announce(text) {
  screenReaderSay(text);
  if (!voice.screenReaderMode() && text) {
    voice.speak(text, {
      rate: Number(state.settings.voice_rate) || 1,
      pitch: Number(state.settings.voice_pitch) || 1,
      interrupt: true,
    });
  }
}

function say(text) {
  return new Promise((resolve) => {
    voice.speak(text, {
      rate: Number(state.settings.voice_rate) || 1,
      pitch: Number(state.settings.voice_pitch) || 1,
      interrupt: true,
      onend: () => resolve(true),
    });
    // 兜底：如果浏览器没有回调，最多等 20 秒
    setTimeout(() => resolve(false), 20000);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function currentLineText() {
  return lines[lineIndex]?.text?.trim() || "";
}

/* -------------------------------------------------------------------------- */
/* 两个界面                                                                    */
/* -------------------------------------------------------------------------- */

function showScreen(name) {
  currentScreen = name === "all" ? "all" : "read";
  $("#screenRead").hidden = currentScreen !== "read";
  $("#screenAll").hidden = currentScreen !== "all";
  const heading = currentScreen === "read" ? $("#readTitle") : $("#allTitle");
  heading?.setAttribute("tabindex", "-1");
  heading?.focus({ preventScroll: true });
  location.hash = currentScreen === "all" ? "#/all" : "#/read";
  announce(currentScreen === "read" ? "阅读界面" : "全部功能");
  if (currentScreen === "all") {
    refreshCounts();
    void refreshStats().then(renderStats).catch(() => {});
    renderBooks();
    renderNotes();
    renderDevices();
  }
}

/* -------------------------------------------------------------------------- */
/* 阅读                                                                        */
/* -------------------------------------------------------------------------- */

function renderLine() {
  const meta = $("#lineMeta");
  const text = $("#lineText");
  if (meta) {
    meta.textContent = lines.length
      ? `第 ${pageNumber} 页 · 第 ${lineIndex + 1} / ${lines.length} 行`
      : "还没有打开书页";
  }
  if (text) {
    text.textContent = lines.length
      ? currentLineText() || "（这一行是空的）"
      : "把手机固定在书页上方，点下面的“开始自动朗读”。";
  }
  try {
    input.setNowPlaying({
      title: bookTitle || "纸伴",
      artist: `第 ${pageNumber} 页 · 第 ${lineIndex + 1} 行`,
      album: "纸伴 · 简化版",
      position: lineIndex,
      duration: Math.max(lines.length, 1),
    });
  } catch {
    /* 没有 MediaSession 的浏览器忽略即可 */
  }
}

function updatePrimary() {
  const button = $("#primaryBtn");
  if (button) {
    button.textContent = autoOn ? "停止自动朗读" : "开始自动朗读";
    button.setAttribute("aria-pressed", String(autoOn));
  }
  const toggle = $("#toggleBtn");
  if (toggle) {
    toggle.textContent = speaking ? "暂停" : "朗读";
    toggle.setAttribute("aria-pressed", String(speaking));
  }
}

async function loadPage(targetBookId, number, index = 0, { speak = false } = {}) {
  try {
    const current = await openPage(targetBookId, number, index);
    if (!current?.page) {
      setStatus("这一页还没有内容，可以用“拍一页并朗读”。", { speak: true });
      return false;
    }
    bookId = targetBookId;
    bookTitle = current.bookTitle || findBook(targetBookId)?.title || "我的书";
    pageNumber = Number(current.pageNumber) || number;
    lines = currentLines().map((line) => ({ text: line.text }));
    pageLines = Array.isArray(current.page.lines) ? current.page.lines : [];
    lineIndex = Math.min(Math.max(0, index), Math.max(0, lines.length - 1));
    setLine(lineIndex);
    renderLine();
    setStatus(`第 ${pageNumber} 页，共 ${lines.length} 行。`, { speak: false });
    syncGestureMap();
    if (speak) void startReading();
    return true;
  } catch (error) {
    setStatus("打开这一页失败：" + (error?.message || "未知原因"), { speak: true });
    return false;
  }
}

function saveProgress() {
  if (!bookId) return;
  setLine(lineIndex);
  setProgress(bookId, pageNumber, lineIndex);
}

async function startReading() {
  if (!lines.length) {
    setStatus("先打开一页书，或点“拍一页并朗读”。", { speak: true });
    return;
  }
  if (!voice.voiceEnabled() || voice.screenReaderMode()) {
    renderLine();
    setStatus("语音朗读已关闭（或处于读屏模式），可以用“下一行”逐行看。", { speak: true });
    return;
  }
  const token = ++playToken;
  speaking = true;
  paused = false;
  updatePrimary();
  announce("开始朗读");
  while (speaking && token === playToken && lineIndex < lines.length) {
    renderLine();
    setStatus(`正在读第 ${lineIndex + 1} 行`, { speak: false });
    const text = currentLineText();
    if (text) {
      await voice.speak(text, {
        rate: Number(state.settings.voice_rate) || 1,
        pitch: Number(state.settings.voice_pitch) || 1,
        interrupt: true,
      });
    }
    if (!speaking || token !== playToken) return;
    saveProgress();
    if (lineIndex >= lines.length - 1) {
      speaking = false;
      updatePrimary();
      setStatus("这一页读完了。翻页后会自动读新的一页。", { speak: true });
      return;
    }
    lineIndex += 1;
    saveProgress();
    await sleep(320);
  }
}

function pauseReading() {
  playToken += 1;
  speaking = false;
  paused = true;
  updatePrimary();
  voice.stop();
  setStatus("已暂停。", { speak: true });
}

function togglePlay() {
  if (speaking) {
    pauseReading();
  } else {
    void startReading();
  }
  vibrate(12);
}

function step(delta) {
  if (!lines.length) {
    setStatus("还没有打开书页。", { speak: true });
    return;
  }
  const next = Math.min(Math.max(0, lineIndex + delta), lines.length - 1);
  if (next === lineIndex) {
    setStatus(delta > 0 ? "已经是最后一行。" : "已经是第一行。", { speak: true });
    return;
  }
  const wasReading = speaking;
  playToken += 1;
  speaking = false;
  lineIndex = next;
  saveProgress();
  renderLine();
  vibrate(10);
  if (wasReading) {
    void startReading();
  } else {
    setStatus(`第 ${lineIndex + 1} 行`, { speak: false });
  }
}

function repeatLine() {
  const text = currentLineText();
  if (!text) {
    setStatus("还没有可读的文字。", { speak: true });
    return;
  }
  setStatus(`重复：第 ${lineIndex + 1} 行`, { speak: false });
  void voice.speak(text, {
    rate: Number(state.settings.voice_rate) || 1,
    pitch: Number(state.settings.voice_pitch) || 1,
    interrupt: true,
  });
}

/* -------------------------------------------------------------------------- */
/* 自动扫描                                                                    */
/* -------------------------------------------------------------------------- */

async function ensureCamera() {
  if (cameraStream) return true;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus("自动扫描需要 HTTPS 打开；也可以用“拍一页并朗读”。", { speak: true });
    return false;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
    });
    const video = $("#cam");
    if (video) {
      video.srcObject = cameraStream;
      await video.play().catch(() => {});
    }
    return true;
  } catch (error) {
    setStatus("相机打不开：" + (error?.message || "请检查权限"), { speak: true });
    return false;
  }
}

async function togglePrimary() {
  if (autoOn) {
    stopAuto();
    return;
  }
  if (gesture.on) {
    stopGesture(true);
    setStatus("已关闭手势，改用自动朗读。", { speak: true });
  }
  if (pointer.on) {
    stopPointer(true);
    setStatus("已关闭指读，改用自动朗读。", { speak: true });
  }
  if (!bookId) {
    const first = state.books?.[0];
    if (first) {
      bookId = first.id;
      bookTitle = first.title;
    } else {
      const demo = await ensureDemoBook().catch(() => null);
      if (demo) {
        bookId = demo.id;
        bookTitle = demo.title;
      } else {
        setStatus("还没有书。先去“全部功能 → 拍一页并朗读”。", { speak: true });
        return;
      }
    }
  }
  const ok = await ensureCamera();
  if (!ok) return;

  // 耳机按键需要媒体会话；这里正是用户手势
  void input.enableMediaControls().catch(() => {});

  autoscan.start({
    getVideo: () => $("#cam"),
    getBookId: () => bookId,
    getLayout: () => pageLayout,
    getRotation: () => pageRotation,
    onStatus: (text) => setStatus(text),
    onError: (error) => setStatus("识别失败：" + (error?.message || "稍后再试")),
    onResult: (result) => void handleScanResult(result),
  });

  autoOn = true;
  updatePrimary();
  setStatus("自动朗读已开启：把书放好，翻页后会自动读。", { speak: true });
}

function stopAuto() {
  autoOn = false;
  autoscan.stop();
  // 释放后摄像头，避免和手势的前摄像头抢设备、也省电
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  const video = $("#cam");
  if (video) video.srcObject = null;
  updatePrimary();
  if (!speaking) voice.stop();
  setStatus("已停止自动朗读。", { speak: true });
}

async function handleScanResult(result) {
  if (!autoOn || !result) return;
  const page = result.page;
  if (result.action === "empty" || !page) {
    setStatus(result.message || "这一帧没看清，调整一下光线。", { speak: false });
    return;
  }
  if (result.action === "same") {
    if (result.unchanged) {
      setStatus(`第 ${page.page_number} 页 · 已看清`, { speak: false });
      return;
    }
    const keep = currentLineText();
    lines = (page.lines || []).map((line) => ({ text: line.text }));
    pageNumber = page.page_number;
    const matched = keep ? lines.findIndex((line) => line.text.trim() === keep) : -1;
    lineIndex = matched >= 0 ? matched : Math.min(lineIndex, Math.max(0, lines.length - 1));
    renderLine();
    setStatus(`第 ${pageNumber} 页 · 内容已更新`, { speak: false });
    return;
  }

  lines = (page.lines || []).map((line) => ({ text: line.text }));
  pageNumber = page.page_number;
  lineIndex = 0;
  saveProgress();
  renderLine();
  setStatus(`第 ${pageNumber} 页，共 ${lines.length} 行，开始朗读。`, { speak: true });
  void startReading();
}

/* -------------------------------------------------------------------------- */
/* 拍一页                                                                      */
/* -------------------------------------------------------------------------- */

async function capturePage(file) {
  if (!file) return;
  let targetBook = bookId;
  if (!targetBook) {
    const first = state.books?.[0];
    targetBook = first ? first.id : (await ensureDemoBook().catch(() => null))?.id;
    if (!targetBook) {
      const created = await createBook("我的书").catch(() => null);
      targetBook = created?.id;
    }
  }
  if (!targetBook) {
    setStatus("还没有可用的书。", { speak: true });
    return;
  }
  bookId = targetBook;
  bookTitle = findBook(bookId)?.title || "我的书";
  const detail = await api.getBook(bookId).catch(() => null);
  const known = (detail?.book?.pages || detail?.pages || []).map((page) => Number(page.page_number) || 0);
  const nextNumber = Math.max(pageNumber || 0, ...known, 0) + 1;
  setStatus("正在识别这一页，请稍等…", { speak: true });
  try {
    const payload = await api.scanPage({
      bookId,
      pageNumber: nextNumber,
      file,
      layout: pageLayout,
      rotation: pageRotation,
      onProgress: (percent) => setStatus(`正在上传 ${percent}%`),
    });
    const page = payload?.page;
    if (!page) throw new Error("识别结果为空");
    await loadPage(bookId, page.page_number, 0, { speak: true });
    await refreshNotes().catch(() => null);
  } catch (error) {
    setStatus("识别失败：" + (error?.message || "请重试"), { speak: true });
  }
}

/* -------------------------------------------------------------------------- */
/* 批注                                                                        */
/* -------------------------------------------------------------------------- */

async function addNote() {
  if (!bookId) {
    setStatus("先打开一页书，再添加批注。", { speak: true });
    return;
  }
  const field = el("textarea", { rows: "3", placeholder: "说出或输入这条批注" });
  if (gesture.lastSelection) field.value = gesture.lastSelection;
  const value = await openDialog({
    title: "添加批注",
    body: el(
      "div",
      {},
      el("p", { text: `保存到第 ${pageNumber} 页，第 ${lineIndex + 1} 行` }),
      field
    ),
    confirmText: "保存",
    getValue: () => field.value.trim(),
  });
  if (!value) return;
  try {
    await createNote({
      book_id: bookId,
      page_number: pageNumber,
      line_number: lineIndex + 1,
      scope: "line",
      text: value,
    });
    setStatus("批注已保存。", { speak: true });
    await refreshNotes().catch(() => {});
    refreshCounts();
  } catch (error) {
    setStatus("批注保存失败：" + (error?.message || ""), { speak: true });
  }
}

function renderNotes() {
  const box = $("#panel-notes");
  if (!box) return;
  box.replaceChildren();
  const notes = state.notes || [];
  if (!notes.length) {
    box.append(el("p", { class: "empty", text: "还没有批注。在阅读界面点“加一条批注”。" }));
    return;
  }
  const list = el("ul", { class: "plain-list" });
  for (const note of notes.slice(0, 20)) {
    list.append(
      el(
        "li",
        { class: "plain-item" },
        el(
          "span",
          { class: "grow" },
          el("strong", { text: note.text }),
          el("span", {
            text: `第 ${note.page_number} 页 · 第 ${(note.line_number || 1)} 行`,
          })
        ),
        el("button", {
          class: "mini",
          type: "button",
          text: "听",
          onclick: () => void voice.speak(note.text, { rate: Number(state.settings.voice_rate) || 1 }),
        }),
        el("button", {
          class: "mini",
          type: "button",
          text: "改",
          onclick: () => void editNote(note),
        }),
        el("button", {
          class: "mini mini-danger",
          type: "button",
          text: "删",
          onclick: async () => {
            try {
              await deleteNote(note.id);
              await refreshNotes().catch(() => {});
              renderNotes();
              refreshCounts();
              setStatus("已删除这条批注。", { speak: true });
            } catch {
              setStatus("删除失败。", { speak: true });
            }
          },
        })
      )
    );
  }
  box.append(list);
}

/* -------------------------------------------------------------------------- */
/* 书架                                                                        */
/* -------------------------------------------------------------------------- */

function renderBooks() {
  const box = $("#panel-books");
  if (!box) return;
  box.replaceChildren();
  const books = state.books || [];
  if (!books.length) {
    box.append(el("p", { class: "empty", text: "书架是空的。点上面的“拍一页并朗读”开始。" }));
    return;
  }
  const list = el("ul", { class: "plain-list" });
  for (const book of books) {
    const pages = book.pages?.length ?? book.page_count ?? 0;
    list.append(
      el(
        "li",
        { class: "plain-item" },
        el(
          "button",
          {
            class: "grow book-open",
            type: "button",
            onclick: async () => {
              const target = book.last_page || (book.pages && book.pages[0]?.page_number) || 1;
              showScreen("read");
              const ok = await loadPage(book.id, target, 0);
              if (ok) void startReading();
            },
          },
          el("strong", { text: book.title }),
          el("span", { text: `${pages} 页` })
        ),
        el("button", {
          class: "mini",
          type: "button",
          text: "改名",
          onclick: () => void renameBook(book),
        }),
        el("button", {
          class: "mini",
          type: "button",
          text: "跳页",
          onclick: () => void jumpToPage(book),
        }),
        el("button", {
          class: "mini mini-danger",
          type: "button",
          text: "删除",
          onclick: () => void removeBook(book),
        })
      )
    );
  }
  box.append(list);
}

/* -------------------------------------------------------------------------- */
/* 蓝牙                                                                        */
/* -------------------------------------------------------------------------- */

function renderDevices() {
  const box = $("#panel-devices");
  const list = $("#deviceList");
  if (!list) return;
  list.replaceChildren();
  const items = devices.list();
  if (!items.length) {
    list.append(el("li", { class: "empty", text: "还没有识别到设备。" }));
  }
  for (const device of items) {
    list.append(
      el(
        "li",
        { class: "plain-item" },
        el(
          "span",
          { class: "grow" },
          el("strong", { text: device.nickname }),
          el("span", { text: devices.KIND_LABELS[device.kind] || "设备" })
        ),
        el("button", {
          class: "mini",
          type: "button",
          text: "改名",
          onclick: async () => {
            const field = el("input", { type: "text", value: device.nickname, maxlength: "40" });
            const value = await openDialog({
              title: "给设备改名",
              body: field,
              confirmText: "保存",
              getValue: () => field.value.trim(),
            });
            if (!value) return;
            devices.rename(device.id, value);
            renderDevices();
            setStatus(`已改名为${value}。`, { speak: true });
          },
        }),
        el("button", {
          class: "mini mini-danger",
          type: "button",
          text: "移除",
          onclick: () => {
            devices.remove(device.id);
            renderDevices();
            setStatus("已移除这个设备。", { speak: true });
          },
        })
      )
    );
  }
  const media = input.status().media;
  const mediaState = $("#mediaState");
  if (mediaState) {
    mediaState.textContent = media.enabled ? "耳机按键已启用" : "耳机按键未启用";
  }
  if (box) box.dataset.count = String(items.length);
  refreshCounts();
}

function startPairing() {
  if (pairingPhase === "waiting") {
    stopPairing("已取消侦测。");
    return;
  }
  pairingPhase = "waiting";
  pairingDeviceId = null;
  const hint = $("#deviceHint");
  if (hint) hint.textContent = "正在侦测…请按一下耳机上的播放 / 暂停键。";
  setStatus("开始侦测：请按一下设备上的按键。", { speak: true });
  void input.enableMediaControls().catch(() => {});
  clearTimeout(pairingTimer);
  pairingTimer = setTimeout(() => {
    if (pairingPhase !== "waiting") return;
    stopPairing("还没收到按键：确认设备已配对、已开机，再试一次。");
  }, 45000);
}

function stopPairing(message) {
  clearTimeout(pairingTimer);
  pairingTimer = null;
  pairingPhase = "idle";
  const hint = $("#deviceHint");
  if (hint) hint.textContent = message;
  setStatus(message, { speak: true });
}

function noteDetected(source, label) {
  const kind = /耳机|媒体/.test(source) ? "headphone" : /手柄/.test(source) ? "gamepad" : "keyboard";
  const { device } = devices.upsert({ kind, source });
  if (pairingPhase === "waiting") {
    pairingPhase = "idle";
    pairingDeviceId = device.id;
    clearTimeout(pairingTimer);
    const hint = $("#deviceHint");
    if (hint) hint.textContent = `已登记：${device.nickname}。可以点“改名”换成你习惯的叫法。`;
    setStatus(`已识别到${device.nickname}。`, { speak: true });
  }
  renderDevices();
}

async function toggleMediaKeys() {
  const media = input.status().media;
  if (media.enabled) {
    input.disableMediaControls();
    setStatus("耳机按键已关闭。", { speak: true });
  } else {
    const result = await input.enableMediaControls();
    setStatus(result?.ok ? "耳机按键已启用。" : result?.reason || "启用失败。", { speak: true });
  }
  renderDevices();
}

/* -------------------------------------------------------------------------- */
/* 设置                                                                        */
/* -------------------------------------------------------------------------- */

function applyPrefs() {
  document.documentElement.style.setProperty("--fs", String(state.settings.font_scale || 1));
  document.documentElement.dataset.contrast = state.settings.high_contrast ? "high" : "normal";
  const rate = $("#rateInput");
  const rateOut = $("#rateOut");
  if (rate) rate.value = String(state.settings.voice_rate || 1);
  if (rateOut) rateOut.textContent = `${Number(state.settings.voice_rate || 1).toFixed(1)}×`;
  const font = $("#fontInput");
  const fontOut = $("#fontOut");
  if (font) font.value = String(state.settings.font_scale || 1);
  if (fontOut) fontOut.textContent = `${Math.round((state.settings.font_scale || 1) * 100)}%`;
  $("#contrastBtn")?.setAttribute("aria-pressed", String(Boolean(state.settings.high_contrast)));
  $("#readerBtn")?.setAttribute("aria-pressed", String(Boolean(state.settings.screen_reader_mode)));
  $("#voiceBtn")?.setAttribute("aria-pressed", String(state.settings.voice_enabled !== false));
  $("#layoutBtn")?.setAttribute("aria-pressed", String(pageLayout === "columns"));
  const theme = state.settings.theme || "auto";
  applyTheme(theme);
  for (const button of document.querySelectorAll("[data-theme-set]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeSet === theme));
  }
  $("#gestureEchoBtn")?.setAttribute("aria-pressed", String(gesture.wordEcho));
  for (const button of document.querySelectorAll("[data-gesture-sensitivity]")) {
    button.setAttribute("aria-pressed", String(button.dataset.gestureSensitivity === gesture.sensitivity));
  }
  updatePointerUI();
  voice.configure(state.settings);
}

async function updateSetting(patch) {
  Object.assign(state.settings, patch);
  applyPrefs();
  try {
    await persistSettings(patch);
  } catch {
    setStatus("设置没有保存成功。", { speak: false });
  }
}

/* -------------------------------------------------------------------------- */
/* 手机连接与数据                                                              */
/* -------------------------------------------------------------------------- */

async function loadPhone() {
  const status = $("#phoneStatus");
  const url = $("#phoneUrl");
  if (!state.offline) {
    try {
      const info = await api.phoneInfo();
      const base = info.primary_url || location.origin;
      const v2 = info.v2_url || base.replace(/\/$/, "") + "/v2/";
      if (url) url.textContent = v2;
      const cert = $("#certLink");
      if (cert) {
        cert.hidden = false;
        cert.href = new URL("/paperpal.mobileconfig", location.origin).href;
      }
      if (status) {
        status.textContent = info.mode === "tunnel"
          ? "公网隧道已开启：手机任意网络都能打开这个地址。"
          : info.secure_context
            ? "局域网 HTTPS：手机连同一个 Wi-Fi 就能打开。"
            : "当前是 HTTP：手机可以打开，但相机受限。";
      }
      return;
    } catch {
      /* 忽略，退回本机地址 */
    }
  }
  if (url) url.textContent = location.origin;
  if (status) status.textContent = "以窗口里打印的地址为准。";
}

async function copyPhoneUrl() {
  const text = $("#phoneUrl")?.textContent || location.origin;
  try {
    await navigator.clipboard.writeText(text);
    setStatus("网址已复制。", { speak: true });
  } catch {
    setStatus("复制失败，请手动记下：" + text, { speak: true });
  }
}

async function exportBackup() {
  try {
    const { text, filename } = await exportData();
    const blob = new Blob([text], { type: "application/json" });
    const name = filename || "paperpal-backup.json";
    const file = new File([blob], name, { type: "application/json" });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "纸伴备份" });
      setStatus("备份已交给系统保存。", { speak: true });
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    setStatus("备份已导出。", { speak: true });
  } catch (error) {
    setStatus("导出失败：" + (error?.message || ""), { speak: true });
  }
}

async function importBackup(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    await importData(payload, "merge");
    setStatus("备份已导入。", { speak: true });
    renderBooks();
    refreshCounts();
  } catch (error) {
    setStatus("导入失败：" + (error?.message || "文件格式不对"), { speak: true });
  }
}

async function clearData() {
  const ok = await confirmDialog("清除所有数据？", "书架、书页和批注都会被删除，设置会保留。");
  if (!ok) return;
  try {
    await clearAllData();
    lines = [];
    pageNumber = 1;
    lineIndex = 0;
    bookId = null;
    renderLine();
    renderBooks();
    renderNotes();
    setStatus("数据已清除。", { speak: true });
  } catch (error) {
    setStatus("清除失败：" + (error?.message || ""), { speak: true });
  }
}

/* -------------------------------------------------------------------------- */
/* 计数与初始加载                                                              */
/* -------------------------------------------------------------------------- */

function renderStats() {
  const node = $("#statsText");
  if (!node) return;
  if (state.offline) {
    node.textContent = "离线状态：统计要连上电脑才能看到。";
    return;
  }
  const stats = state.stats || {};
  const pages = Number(stats.pages ?? 0);
  const notes = Number(stats.notes ?? state.notes?.length ?? 0);
  const minutes = Math.round(Number(stats.reading_seconds || 0) / 60);
  const streak = Number(stats.streak_days || 0);
  node.textContent = `已读 ${pages} 页 · 批注 ${notes} 条 · 累计朗读 ${minutes} 分钟 · 连续 ${streak} 天`;
}

async function renameBook(book) {
  const field = el("input", { type: "text", value: book.title, maxlength: "60" });
  const value = await openDialog({
    title: "修改书名",
    body: field,
    confirmText: "保存",
    getValue: () => field.value.trim(),
  });
  if (!value) return;
  try {
    await api.updateBook(book.id, { title: value });
    await refreshBooks();
    renderBooks();
    if (bookId === book.id) bookTitle = value;
    setStatus(`书名已改为${value}。`, { speak: true });
  } catch (error) {
    setStatus("改名失败：" + (error?.message || ""), { speak: true });
  }
}

async function jumpToPage(book) {
  const field = el("input", { type: "number", min: "1", max: "9999", value: String(pageNumber) });
  const value = await openDialog({
    title: "跳到第几页",
    body: field,
    confirmText: "打开",
    getValue: () => Number(field.value),
  });
  if (!value) return;
  showScreen("read");
  const ok = await loadPage(book.id, value, 0);
  if (ok) void startReading();
}

async function removeBook(book) {
  const ok = await confirmDialog(`删除《${book.title}》？`, "这本书的所有书页和批注都会被删除。");
  if (!ok) return;
  try {
    await deleteBook(book.id);
    if (bookId === book.id) {
      bookId = null;
      lines = [];
      renderLine();
    }
    renderBooks();
    refreshCounts();
    setStatus("已删除这本书。", { speak: true });
  } catch (error) {
    setStatus("删除失败：" + (error?.message || ""), { speak: true });
  }
}

async function editNote(note) {
  const field = el("textarea", { rows: "3" });
  field.value = note.text;
  const value = await openDialog({
    title: "修改批注",
    body: field,
    confirmText: "保存",
    getValue: () => field.value.trim(),
  });
  if (!value) return;
  try {
    await updateNote(note.id, { text: value });
    await refreshNotes().catch(() => {});
    renderNotes();
    refreshCounts();
    setStatus("批注已更新。", { speak: true });
  } catch (error) {
    setStatus("修改失败：" + (error?.message || ""), { speak: true });
  }
}

let qrVisible = false;

async function showQr() {
  const box = $("#qrBox");
  if (!box) return;
  qrVisible = !qrVisible;
  box.hidden = !qrVisible;
  if (!qrVisible) return;
  try {
    const info = await api.phoneInfo();
    box.replaceChildren();
    const svgMarkup = info.qr_svg_v2 || info.qr_svg;
    if (svgMarkup) {
      box.innerHTML = svgMarkup;
      const svg = box.querySelector("svg");
      if (svg) {
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "手机打开纸伴的二维码");
        svg.style.width = "100%";
        svg.style.height = "auto";
      }
    } else {
      box.textContent = "没有二维码，直接把上面的网址输入手机浏览器。";
    }
    setStatus("二维码已显示，用手机相机扫一下。", { speak: true });
  } catch (error) {
    box.textContent = "二维码读取失败：" + (error?.message || "");
  }
}

async function voiceCommand() {
  if (!voice.recognitionSupported()) {
    setStatus("这个浏览器不支持语音识别，请直接用按钮。", { speak: true });
    return;
  }
  setStatus("我在听，请说指令，比如“下一行”“暂停”“加批注”。", { speak: true });
  try {
    const { transcript } = await voice.listen({ timeout: 8000 });
    const command = voice.parseCommand(transcript);
    if (!command) {
      setStatus(`没听清：${transcript || "没有声音"}`, { speak: true });
      return;
    }
    setStatus(`听到：${command.label}`, { speak: false });
    switch (command.intent) {
      case "next":
        step(1);
        break;
      case "prev":
        step(-1);
        break;
      case "toggle":
        togglePlay();
        break;
      case "note":
        await addNote();
        break;
      case "repeat":
        repeatLine();
        break;
      case "back":
        showScreen("read");
        break;
      case "scan":
        $("#pageInput")?.click();
        break;
      default:
        announce(`已识别：${command.label}，这个指令暂时没有对应操作。`);
    }
  } catch (error) {
    setStatus("语音识别失败：" + (error?.message || "请再试一次"), { speak: true });
  }
}

/* -------------------------------------------------------------------------- */
/* 手势控制（gesture-engine）                                                  */
/* -------------------------------------------------------------------------- */

const HANDS_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/";
const HANDS_CDN_BACKUP = "https://unpkg.com/@mediapipe/hands@0.4.1675469240/";

function applyTheme(choice) {
  const effective =
    choice === "auto" ? (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light") : choice;
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themeChoice = choice;
}

function setGestureStatus(text) {
  const node = $("#gestureStatus");
  if (node) node.textContent = text;
}

function updateGestureUI() {
  const button = $("#gestureBtn");
  if (button) {
    button.textContent = gesture.on ? "关闭手势" : "开启手势";
    button.setAttribute("aria-pressed", String(gesture.on));
  }
  $("#gestureEchoBtn")?.setAttribute("aria-pressed", String(gesture.wordEcho));
}

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("下载失败：" + src));
    document.head.append(script);
    window.setTimeout(() => reject(new Error("加载超时：" + src)), 25000);
  });
}

async function loadHandsModel() {
  if (window.Hands) return null;
  if (gesture.handsPromise) return gesture.handsPromise;
  gesture.handsPromise = (async () => {
    let lastError = null;
    for (const base of [HANDS_CDN, HANDS_CDN_BACKUP]) {
      try {
        await loadScriptOnce(base + "hands.js");
        if (window.Hands) {
          gesture.cdnBase = base;
          return base;
        }
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("手势模型下载失败，请检查网络");
  })().catch((error) => {
    gesture.handsPromise = null;
    throw error;
  });
  return gesture.handsPromise;
}

/** 用当前页的 OCR 行坐标生成 gesture-engine 需要的文字地图。 */
function buildGestureMap() {
  const source = Array.isArray(pageLines) && pageLines.length
    ? pageLines
    : lines.map((line, index) => ({ id: `l${index + 1}`, text: line.text, bbox: [] }));
  const raw = source.filter((line) => String(line.text || "").trim());
  if (!raw.length) return null;

  const boxes = raw.map((line) => (Array.isArray(line.bbox) ? line.bbox.map(Number) : null));
  const hasBoxes = boxes.every((box) => box && box.length === 4 && box[2] > 0 && box[3] > 0);
  const width = hasBoxes ? Math.max(...boxes.map((box) => box[0] + box[2])) : 1000;
  const height = hasBoxes ? Math.max(...boxes.map((box) => box[1] + box[3])) : 1000;
  const lineHeight = height / raw.length;

  const mapped = raw.map((line, index) => ({
    id: String(line.id || `l${index + 1}`),
    text: String(line.text || "").trim() || "…",
    reading_order: index + 1,
    bbox_rectified: hasBoxes
      ? boxes[index]
      : [width * 0.04, index * lineHeight + lineHeight * 0.08, width * 0.92, lineHeight * 0.84],
  }));
  return { lines: mapped, rectified_size: [width, height], source_size: [width, height] };
}

function syncGestureMap() {
  if (!gesture.on || !gesture.engine) return;
  const map = buildGestureMap();
  if (!map) {
    setGestureStatus("这一页没有文字，手势暂不可用。");
    return;
  }
  try {
    gesture.engine.setTextMap(map);
    setGestureStatus(`手势已同步：第 ${pageNumber} 页，共 ${map.lines.length} 行。`);
  } catch (error) {
    setGestureStatus("手势地图失败：" + (error?.message || error));
  }
}

async function startGesture() {
  if (gesture.on || gesture.loading) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus("手势需要 HTTPS 和摄像头：请用隧道地址打开。", { speak: true });
    setGestureStatus("不可用：需要 HTTPS 和摄像头。");
    return;
  }
  if (!lines.length) {
    setStatus("先打开一页书，再开启手势。", { speak: true });
    setGestureStatus("还没有书页。");
    return;
  }
  if (autoOn) {
    stopAuto();
    setStatus("已关闭自动朗读，切换到手势控制。", { speak: true });
  }
  if (pointer.on) {
    stopPointer(true);
  }

  gesture.loading = true;
  setGestureStatus("正在加载手势模型…");
  try {
    await loadHandsModel();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 960 },
        height: { ideal: 540 },
        frameRate: { ideal: 24, max: 30 },
      },
    });
    gesture.stream = stream;
    const video = $("#gestureCam");
    video.srcObject = stream;
    await video.play();

    const engine = new window.GestureEngine(video, {
      canvas: $("#gestureCanvas"),
      mapViewport: $("#gestureViewport"),
      requestCamera: false,
      mirrored: true,
      soundEnabled: true,
      locateFile: (file) => (gesture.cdnBase || HANDS_CDN) + file,
      onHistory: handleGestureHistory,
      onWordFocus: handleGestureWord,
      onSelection: handleGestureSelection,
      onStateChange: handleGestureState,
      onHandUpdate: handleHandUpdate,
      onError: (error) => setGestureStatus("手势出错：" + (error?.message || error)),
    });
    engine.setTextMap(buildGestureMap());
    await engine.init();

    gesture.engine = engine;
    gesture.on = true;
    updateGestureUI();
    setGestureStatus("手势已开启：随手左右或上下挥动换行，张开五指暂停。");
    announce("手势已开启。把手放在摄像头前，向右或向下挥是下一行，向左或向上挥是上一行，张开五指停一下是暂停。");
  } catch (error) {
    stopGesture(true);
    const message = location.protocol === "file:"
      ? "双击打开时浏览器不给摄像头；请从隧道或局域网地址打开。"
      : (error?.message || "请检查摄像头权限");
    setStatus("手势开启失败：" + message, { speak: true });
    setGestureStatus("开启失败：" + message);
  } finally {
    gesture.loading = false;
  }
}

function stopGesture(silent = false) {
  gesture.on = false;
  gesture.pausedByGesture = false;
  try {
    gesture.engine?.destroy?.();
  } catch {
    /* 忽略 */
  }
  gesture.engine = null;
  if (gesture.stream) {
    gesture.stream.getTracks().forEach((track) => track.stop());
    gesture.stream = null;
  }
  const video = $("#gestureCam");
  if (video) video.srcObject = null;
  updateGestureUI();
  if (!silent) {
    setGestureStatus("手势已关闭。");
    setStatus("手势已关闭。", { speak: true });
  }
}

function toggleGesture() {
  if (gesture.on) stopGesture();
  else void startGesture();
}

function jumpToLineIndex(index) {
  if (!lines.length) return;
  const next = Math.min(Math.max(0, index), lines.length - 1);
  if (next === lineIndex) return;
  const wasReading = speaking;
  playToken += 1;
  speaking = false;
  lineIndex = next;
  saveProgress();
  renderLine();
  vibrate(8);
  if (wasReading) void startReading();
}

function gestureJump(lineId) {
  const map = gesture.engine?.getTextMap?.();
  const list = map?.lines || [];
  const index = list.findIndex((line) => String(line.id) === String(lineId));
  if (index < 0) return;
  const now = Date.now();
  if (now - gesture.lastMoveAt < 220) return;
  gesture.lastMoveAt = now;
  jumpToLineIndex(index);
}

function handleGestureHistory(entry) {
  if (!entry) return;
  // 换行/暂停由下面更宽容的滑动识别负责；这里只保留“指读模式”的漏读与跳读
  if (entry.type === "missed_line" || entry.type === "skip_line") {
    gestureJump(entry.detail);
  }
}

const GESTURE_SWIPE = {
  low: { distance: 0.22, window: 460 },
  mid: { distance: 0.15, window: 400 },
  high: { distance: 0.11, window: 350 },
};
const GESTURE_HOLD_MS = 800;

function palmCenter(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 21) return null;
  const ids = [0, 5, 9, 13, 17];
  let x = 0;
  let y = 0;
  for (const id of ids) {
    x += landmarks[id].x;
    y += landmarks[id].y;
  }
  return { x: x / ids.length, y: y / ids.length };
}

function gestureFeedback(text, tone = 880) {
  setGestureStatus(text);
  if (text) screenReaderSay(text);
  try {
    gesture.engine?.playTone?.(tone, 0.05);
  } catch {
    /* 忽略 */
  }
  vibrate(14);
}

function doGestureAction(action) {
  const now = Date.now();
  if (now - gesture.tracker.lastSwipeAt < 420) return;
  gesture.tracker.lastSwipeAt = now;

  if (action === "next") {
    if (!lines.length) return;
    jumpToLineIndex(lineIndex + 1);
    gestureFeedback("下一行", 920);
    if (!speaking) repeatLine();
  } else if (action === "prev") {
    if (!lines.length) return;
    jumpToLineIndex(lineIndex - 1);
    gestureFeedback("上一行", 700);
    if (!speaking) repeatLine();
  } else if (action === "toggle") {
    if (speaking) {
      pauseReading();
      gestureFeedback("暂停", 600);
    } else {
      void startReading();
      gestureFeedback("继续朗读", 980);
    }
  } else if (action === "repeat") {
    repeatLine();
    gestureFeedback("重读这一行", 820);
  }
}

function detectSwipe(now) {
  const tracker = gesture.tracker;
  const config = GESTURE_SWIPE[gesture.sensitivity] || GESTURE_SWIPE.mid;
  const samples = tracker.samples;
  while (samples.length && now - samples[0].t > config.window) samples.shift();
  if (samples.length < 2) return null;

  const latest = samples[samples.length - 1];
  const base = samples[0];
  const duration = latest.t - base.t;
  if (duration < 90) return null;

  const dx = latest.x - base.x;
  const dy = latest.y - base.y;
  const distance = Math.hypot(dx, dy);
  if (distance < config.distance) return null;

  // 手慢慢漂移不算挥手：要求平均速度够快
  const speed = distance / (duration / 1000);
  if (speed < 0.42) return null;

  // 前置摄像头原始画面没有镜像：手向右挥时图像 x 变小，所以 dx<0 才是“向右”
  if (Math.abs(dx) >= Math.abs(dy) * 1.15) {
    return dx < 0 ? "next" : "prev";
  }
  if (Math.abs(dy) >= Math.abs(dx) * 1.15) {
    return dy > 0 ? "next" : "prev";
  }
  return null;
}

function detectHold(hand, now) {
  const tracker = gesture.tracker;
  const count = Number(hand?.fingers?.count);
  const posture = count >= 5 ? "open" : count === 0 ? "fist" : "";
  if (!posture) {
    tracker.hold = null;
    tracker.holdArmed = true;
    return;
  }
  if (!tracker.hold || tracker.hold.posture !== posture) {
    tracker.hold = { posture, since: now };
    tracker.holdArmed = true;
    return;
  }
  if (!tracker.holdArmed) return;
  if (now - tracker.hold.since < GESTURE_HOLD_MS) return;
  tracker.holdArmed = false;
  if (posture === "open") doGestureAction("toggle");
  else if (posture === "fist") doGestureAction("repeat");
}

function handleHandUpdate(payload) {
  if (!gesture.on) return;
  const tracker = gesture.tracker;
  const hands = payload?.hands || [];
  const now = performance.now();
  if (now - (gesture.lastLiveAt || 0) > 450) {
    gesture.lastLiveAt = now;
    const live = $("#gestureLive");
    if (live) {
      live.textContent = hands.length
        ? `已看到 ${hands.length} 只手 · ${Math.round(payload.fps || 0)} 帧/秒`
        : "没看到手：把手放到前置摄像头前 20~40 厘米";
    }
  }
  if (!hands.length) {
    // MediaPipe 偶尔丢一帧，不能立刻清空缓冲，否则挥手永远凑不满位移
    if (!tracker.lastSeenAt) tracker.lastSeenAt = now;
    if (now - tracker.lastSeenAt > 700) {
      tracker.samples.length = 0;
      tracker.hold = null;
      tracker.holdArmed = true;
    }
    return;
  }
  tracker.lastSeenAt = now;

  const hand = hands[0];
  const palm = palmCenter(hand.landmarks);
  if (palm) {
    tracker.samples.push({ x: palm.x, y: palm.y, t: now });
    if (tracker.samples.length > 40) tracker.samples.shift();
  }

  detectHold(hand, now);
  const action = detectSwipe(now);
  if (action) {
    tracker.samples.length = 0;
    doGestureAction(action);
  }
}

function handleGestureWord(data) {
  if (!data) return;
  if (data.event === "missed_line" || data.event === "skip_line") {
    gestureJump(data.lineId);
    return;
  }
  if (data.event !== "focus" || !gesture.wordEcho || speaking) return;
  const word = String(data.word || "").trim();
  if (!word) return;
  void voice.speak(word, { rate: Number(state.settings.voice_rate) || 1, interrupt: true });
  setGestureStatus("指读：" + word);
}

function handleGestureSelection(data) {
  const text = String(data?.text || "").replace(/\s+/g, " ").trim();
  gesture.lastSelection = text;
  if (!text) {
    setGestureStatus("框选没有命中文字。");
    return;
  }
  announce("已选中：" + text.slice(0, 80));
  setGestureStatus("已选中：" + text.slice(0, 60));
  vibrate([10, 40, 10]);
}

function handleGestureState(info) {
  if (!info) return;
  const hint = String(info.hint || "");
  // 手放下时引擎会报“未检测到手”，不要反复打断提示
  if (/未检测到手/.test(hint)) return;
  setGestureStatus((info.label || "手势") + (hint ? " · " + hint : ""));
}

/* -------------------------------------------------------------------------- */
/* 指读模式：后置摄像头 + 食指 → 字                                            */
/* -------------------------------------------------------------------------- */

function setPointerStatus(text) {
  const node = $("#pointerStatus");
  if (node) node.textContent = text;
}

function setPointerLive(text) {
  const node = $("#pointerLive");
  if (node) node.textContent = text;
}

function updatePointerUI() {
  const button = $("#pointerBtn");
  if (button) {
    button.textContent = pointer.on ? "关闭指读" : "开启指读";
    button.setAttribute("aria-pressed", String(pointer.on));
  }
  for (const node of document.querySelectorAll("[data-pointer-unit]")) {
    node.setAttribute("aria-pressed", String(node.dataset.pointerUnit === pointer.unit));
  }
  const auto = $("#pointerAutoBtn");
  if (auto) {
    auto.textContent = `翻页后自动重识别：${pointer.autoRescan ? "开" : "关"}`;
    auto.setAttribute("aria-pressed", String(pointer.autoRescan));
  }
}

async function startPointer() {
  if (pointer.on || pointer.loading) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus("指读需要 HTTPS 和摄像头：请用隧道地址打开。", { speak: true });
    setPointerStatus("不可用：需要 HTTPS 和摄像头。");
    return;
  }
  if (gesture.on) stopGesture(true);
  if (autoOn) stopAuto();

  pointer.loading = true;
  setPointerStatus("正在启动后置摄像头…");
  try {
    await loadHandsModel();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 960 },
        frameRate: { ideal: 20, max: 30 },
      },
    });
    pointer.stream = stream;
    const video = $("#pointerCam");
    video.srcObject = stream;
    await video.play();

    const hands = new window.Hands({ locateFile: (file) => (gesture.cdnBase || HANDS_CDN) + file });
    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 0,
      minDetectionConfidence: 0.4,
      minTrackingConfidence: 0.3,
    });
    hands.onResults(handlePointerResults);
    pointer.hands = hands;
    pointer.video = video;
    pointer.on = true;
    pointer.lastKey = "";
    updatePointerUI();
    setPointerStatus("指读已开启。先点“识别这一页”，再用食指指字。");
    announce("指读已开启。把手机架在书上方，先点识别这一页，然后用食指指书上的字。");
    pointerLoop();
  } catch (error) {
    stopPointer(true);
    const message = location.protocol === "file:"
      ? "双击打开时浏览器不给摄像头；请用隧道或局域网地址。"
      : (error?.message || "请检查摄像头权限");
    setStatus("指读开启失败：" + message, { speak: true });
    setPointerStatus("开启失败：" + message);
  } finally {
    pointer.loading = false;
  }
}

function pointerLoop() {
  if (!pointer.on) return;
  const run = async () => {
    if (!pointer.on) return;
    const video = pointer.video;
    if (video && video.readyState >= 2) {
      try {
        await pointer.hands.send({ image: video });
      } catch {
        /* 单帧失败忽略 */
      }
    }
    pointer.loopTimer = window.setTimeout(() => requestAnimationFrame(run), 80);
  };
  requestAnimationFrame(run);
}

function stopPointer(silent = false) {
  pointer.on = false;
  window.clearTimeout(pointer.loopTimer);
  if (pointer.stream) {
    pointer.stream.getTracks().forEach((track) => track.stop());
    pointer.stream = null;
  }
  const video = $("#pointerCam");
  if (video) video.srcObject = null;
  try {
    pointer.hands?.close?.();
  } catch {
    /* 忽略 */
  }
  pointer.hands = null;
  pointer.map = null;
  pointer.lastKey = "";
  setPointerLive("未开启摄像头。");
  clearPointerCanvas();
  updatePointerUI();
  if (!silent) {
    setPointerStatus("指读已关闭。");
    setStatus("指读已关闭。", { speak: true });
  }
}

function togglePointer() {
  if (pointer.on) stopPointer();
  else void startPointer();
}

function clearPointerCanvas() {
  const canvas = $("#gestureCanvas");
  const ctx = canvas?.getContext?.("2d");
  if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

async function capturePointerFrame() {
  const video = pointer.video;
  if (!video || !video.videoWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.92));
}

async function scanPointerPage() {
  if (!pointer.on) {
    setStatus("先开启指读。", { speak: true });
    return;
  }
  if (pointer.scanning) return;
  let targetBook = bookId;
  if (!targetBook) {
    targetBook = state.books?.[0]?.id || (await ensureDemoBook().catch(() => null))?.id;
  }
  if (!targetBook) {
    setStatus("还没有书，请先拍一页或打开演示内容。", { speak: true });
    return;
  }
  const file = await capturePointerFrame();
  if (!file) {
    setStatus("摄像头还没准备好，稍等一下再识别。", { speak: true });
    return;
  }
  setPointerStatus("正在识别画面里的文字…");
  setStatus("正在识别这一页…", { speak: true });
  pointer.scanning = true;
  pointer.lastScanAt = Date.now();
  try {
    const payload = await api.autoScan({
      bookId: targetBook,
      file,
      layout: pageLayout,
      rotation: pageRotation,
    });
    const page = payload?.page;
    if (!page || !Array.isArray(page.lines) || !page.lines.length) {
      throw new Error("画面里没识别到文字，把书放进画面、光线亮一点再试。");
    }
    const width = Number(page.width) || pointer.video?.videoWidth || 0;
    const height = Number(page.height) || pointer.video?.videoHeight || 0;
    const lines = page.lines
      .filter((line) => Array.isArray(line.bbox) && line.bbox.length === 4 && line.bbox[3] > 0)
      .map((line) => ({ id: String(line.id || line.reading_order), text: String(line.text || ""), bbox: line.bbox.map(Number) }));
    if (!lines.length) throw new Error("识别结果缺少坐标，换一页再试。");
    pointer.map = { width, height, lines };
    await loadPage(targetBook, page.page_number, 0);
    const chars = lines.reduce((sum, line) => sum + Array.from(line.text).length, 0);
    setPointerStatus(`已识别 ${lines.length} 行 / ${chars} 字。用食指指字。`);
    announce(`识别完成，共 ${lines.length} 行。用食指指书上的字，指到哪读到哪。`);
  } catch (error) {
    const message = error?.message || "识别失败";
    setStatus("指读识别失败：" + message, { speak: true });
    setPointerStatus("识别失败：" + message);
  } finally {
    pointer.scanning = false;
  }
}

function pointerTargetFrom(nx, ny) {
  const map = pointer.map;
  if (!map || !map.lines.length || !map.width || !map.height) return null;
  let best = null;
  for (const line of map.lines) {
    const [bx, by, bw, bh] = line.bbox;
    const x0 = bx / map.width;
    const y0 = by / map.height;
    const w = bw / map.width;
    const h = bh / map.height;
    const insideX = nx >= x0 - 0.02 && nx <= x0 + w + 0.02;
    const insideY = ny >= y0 - 0.015 && ny <= y0 + h + 0.015;
    const distance = insideY && insideX ? 0 : Math.abs(ny - (y0 + h / 2));
    if (!best || distance < best.distance) best = { line, x0, y0, w, h, distance };
  }
  if (!best || best.distance > 0.05) return null;
  const chars = Array.from(best.line.text);
  if (!chars.length) return null;
  const ratio = Math.min(0.999, Math.max(0, (nx - best.x0) / best.w));
  const index = Math.floor(ratio * chars.length);
  return {
    line: best.line,
    chars,
    index,
    char: chars[index],
    x: best.x0 + ((index + 0.5) / chars.length) * best.w,
    y: best.y0 + best.h / 2,
    width: best.w / chars.length,
    height: best.h,
  };
}

function pointerPhrase(target) {
  if (!target) return "";
  if (pointer.unit === "line") return target.line.text;
  if (pointer.unit === "word") {
    const start = Math.max(0, target.index - 1);
    const end = Math.min(target.chars.length, target.index + 2);
    return target.chars.slice(start, end).join("");
  }
  return target.char;
}

function drawPointerTarget(target, nx, ny) {
  const canvas = $("#gestureCanvas");
  const ctx = canvas?.getContext?.("2d");
  if (!canvas || !ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (nx != null && ny != null) {
    ctx.beginPath();
    ctx.arc(nx * canvas.width, ny * canvas.height, 10, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15,107,88,.7)";
    ctx.fill();
  }
  if (!target) return;
  ctx.strokeStyle = "rgba(15,107,88,.95)";
  ctx.lineWidth = 3;
  ctx.strokeRect(
    target.x * canvas.width,
    target.y * canvas.height - (target.height * canvas.height) / 2,
    target.width * canvas.width,
    target.height * canvas.height
  );
}

function handlePointerResults(results) {
  if (!pointer.on) return;
  const landmarks = results?.multiHandLandmarks?.[0];
  if (!landmarks || landmarks.length < 9) {
    setPointerLive(pointer.map ? "没看到手：把食指伸到书页上方、镜头里。" : "没看到手；先点“识别这一页”。");
    if (!pointer.noHandSince) pointer.noHandSince = performance.now();
    // 丢一两帧不要把“稳定指字”打断
    if (performance.now() - pointer.noHandSince > 600) {
      clearPointerCanvas();
      pointer.lastKey = "";
    }
    // 手放下且稳定 2.5 秒，才做一次自动重识别（翻页后不用手动点）
    if (
      pointer.autoRescan &&
      pointer.map &&
      !pointer.scanning &&
      performance.now() - pointer.noHandSince > 2500 &&
      Date.now() - pointer.lastScanAt > 6000
    ) {
      pointer.lastScanAt = Date.now();
      void scanPointerPage();
    }
    return;
  }
  pointer.noHandSince = 0;
  const tip = landmarks[8];
  const nx = tip.x;
  const ny = tip.y;
  const target = pointerTargetFrom(nx, ny);
  drawPointerTarget(target, nx, ny);
  if (!target) {
    setPointerLive("食指在文字外面，指到字上试试。");
    pointer.lastKey = "";
    return;
  }

  const key = `${target.line.id}:${pointer.unit === "line" ? "line" : target.index}:${pointer.unit}`;
  const now = performance.now();
  if (key !== pointer.lastKey) {
    pointer.lastKey = key;
    pointer.stableAt = now;
    return;
  }
  if (now - pointer.stableAt < 160) return;
  const phrase = pointerPhrase(target);
  if (!phrase) return;
  if (now - pointer.lastSpeakAt < 380) return;
  pointer.lastSpeakAt = now;

  const row = pointer.map.lines.findIndex((line) => line.id === target.line.id) + 1;
  const label = pointer.unit === "line" ? `第 ${row} 行` : `第 ${row} 行第 ${target.index + 1} 字`;
  setPointerStatus(`${label}：${phrase}`);
  setPointerLive("已看到手");
  vibrate(10);
  void voice.speak(phrase, { rate: Number(state.settings.voice_rate) || 1, interrupt: true });
}

function refreshCounts() {
  const count = (node, value) => {
    if (!node) return;
    node.textContent = value > 0 ? String(value) : "";
  };
  count($("#booksCount"), state.books?.length || 0);
  count($("#notesCount"), state.notes?.length || 0);
  count($("#devicesCount"), devices.count());
}

async function bookPages(book) {
  const detail = await api.getBook(book.id).catch(() => null);
  return detail?.book?.pages || detail?.pages || [];
}

async function firstExistingPage(book) {
  const pages = await bookPages(book);
  return pages.length ? Number(pages[0].page_number) || 1 : 1;
}

/** 演示内容优先选“行数最多”的那一页，避免旧测试留下的空白页。 */
async function richestPage(book) {
  const pages = await bookPages(book);
  if (!pages.length) return 1;
  // 优先用内置的示例页（论读书 那 6 行），比真实扫描件更适合演示
  const seeded = pages.find((page) => String(page.id).startsWith("pg_demo_paperpal_"));
  if (seeded) return Number(seeded.page_number) || 1;
  const best = pages
    .slice()
    .sort((a, b) => (b.line_count || 0) - (a.line_count || 0) || (a.page_number || 0) - (b.page_number || 0))[0];
  return Number(best.page_number) || 1;
}

/** 打开一本书的某一页；页号失效（旧进度）时自动退到第一页。 */
async function openBestPage(book, preferredNumber = 0, preferredLine = 0) {
  const candidates = [];
  if (preferredNumber) candidates.push(preferredNumber);
  const first = await firstExistingPage(book);
  candidates.push(first, 1);
  for (const number of [...new Set(candidates.filter(Boolean))]) {
    const ok = await loadPage(book.id, number, preferredLine);
    if (ok) return true;
  }
  return false;
}

async function loadLastRead() {
  const progress = state.progress?.[0];
  if (progress?.book_id) {
    const book = state.books?.find((item) => item.id === progress.book_id);
    if (book?.demo) {
      // 演示书直接打开内容最全的那页，避免旧测试留下的空白页
      const ok = await openBestPage(book, await richestPage(book));
      if (ok) {
        setStatus(`演示内容：第 ${pageNumber} 页，共 ${lines.length} 行。`, { speak: true });
        return true;
      }
    } else if (book) {
      const ok = await openBestPage(book, progress.page_number || 0, progress.line_index || 0);
      if (ok) {
        setStatus(`继续上次阅读：第 ${pageNumber} 页，第 ${lineIndex + 1} 行。`, { speak: true });
        return true;
      }
    }
  }
  const book = state.books?.find((item) => (item.pages?.length || item.page_count || 0) > 0);
  if (book) return openBestPage(book, 0);
  return false;
}

async function resumeReading() {
  showScreen("read");
  if (lines.length) {
    void startReading();
    return;
  }
  const ok = await loadLastRead();
  if (ok) void startReading();
  else setStatus("还没有可读的内容，先去“拍一页并朗读”。", { speak: true });
}

async function startDemo() {
  showScreen("read");
  setStatus("正在打开演示内容…", { speak: true });
  try {
    const demo = state.books?.find((item) => item.demo) || (await ensureDemoBook());
    if (!demo) throw new Error("演示内容不可用");
    const ok = await openBestPage(demo, await richestPage(demo));
    if (!ok) throw new Error("演示页不存在");
    if (!lines.length) throw new Error("演示页没有文字");
    void startReading();
  } catch (error) {
    setStatus("演示内容打不开：" + (error?.message || ""), { speak: true });
  }
}

/* -------------------------------------------------------------------------- */
/* 交互绑定                                                                    */
/* -------------------------------------------------------------------------- */

function handleAction(action) {
  switch (action) {
    case "primary":
      void togglePrimary();
      break;
    case "toggle":
      togglePlay();
      break;
    case "prev":
      step(-1);
      break;
    case "next":
      step(1);
      break;
    case "repeat":
      repeatLine();
      break;
    case "note":
      void addNote();
      break;
    case "resume":
      void resumeReading();
      break;
    case "demo":
      void startDemo();
      break;
    case "capture":
      $("#pageInput")?.click();
      break;
    case "pair":
      startPairing();
      break;
    case "media-toggle":
      void toggleMediaKeys();
      break;
    case "copy-url":
      void copyPhoneUrl();
      break;
    case "refresh-phone":
      void loadPhone();
      break;
    case "export":
      void exportBackup();
      break;
    case "import":
      $("#importInput")?.click();
      break;
    case "clear":
      void clearData();
      break;
    case "gesture-toggle":
      toggleGesture();
      break;
    case "pointer-toggle":
      togglePointer();
      break;
    case "pointer-scan":
      void scanPointerPage();
      break;
    case "pointer-auto":
      pointer.autoRescan = !pointer.autoRescan;
      try {
        localStorage.setItem("paperpal.v2.pointerAuto", pointer.autoRescan ? "1" : "0");
      } catch {
        /* 忽略 */
      }
      updatePointerUI();
      setStatus(pointer.autoRescan ? "翻页后会自动重新识别。" : "已关闭自动重识别。", { speak: true });
      break;
    case "gesture-echo":
      gesture.wordEcho = !gesture.wordEcho;
      try {
        localStorage.setItem(GESTURE_ECHO_KEY, gesture.wordEcho ? "1" : "0");
      } catch {
        /* 忽略 */
      }
      applyPrefs();
      setStatus(gesture.wordEcho ? "指读单字已开启。" : "指读单字已关闭。", { speak: true });
      break;
    case "voice":
      void voiceCommand();
      break;
    case "voice-toggle": {
      const enabled = state.settings.voice_enabled === false;
      void updateSetting({ voice_enabled: enabled });
      if (!enabled) voice.stop();
      setStatus(enabled ? "语音提示已打开。" : "语音提示已关闭，只保留读屏播报。", { speak: true });
      break;
    }
    case "layout-toggle": {
      pageLayout = pageLayout === "columns" ? "none" : "columns";
      try {
        localStorage.setItem(LAYOUT_KEY, pageLayout);
      } catch {
        /* 忽略 */
      }
      applyPrefs();
      setStatus(pageLayout === "columns" ? "识别方式：双栏。" : "识别方式：单栏。", { speak: true });
      break;
    }
    case "rotate":
      pageRotation = (pageRotation + 90) % 360;
      setStatus(`下次拍照会旋转 ${pageRotation} 度。`, { speak: true });
      break;
    case "show-qr":
      void showQr();
      break;
    case "contrast":
      void updateSetting({ high_contrast: !state.settings.high_contrast });
      break;
    case "reader-mode": {
      const next = !state.settings.screen_reader_mode;
      void updateSetting({ screen_reader_mode: next });
      if (next) voice.stop();
      announce(next ? "已打开读屏模式，交给系统播报。" : "已关闭读屏模式。");
      break;
    }
    default:
      break;
  }
}

function bind() {
  document.addEventListener("click", (event) => {
    const screenButton = event.target.closest("button[data-screen]");
    if (screenButton) {
      showScreen(screenButton.dataset.screen);
      return;
    }
    const themeButton = event.target.closest("[data-theme-set]");
    if (themeButton) {
      event.preventDefault();
      void updateSetting({ theme: themeButton.dataset.themeSet });
      return;
    }
    const unitButton = event.target.closest("[data-pointer-unit]");
    if (unitButton) {
      event.preventDefault();
      pointer.unit = unitButton.dataset.pointerUnit;
      try {
        localStorage.setItem("paperpal.v2.pointerUnit", pointer.unit);
      } catch {
        /* 忽略 */
      }
      updatePointerUI();
      const names = { char: "读字", word: "读词", line: "读整行" };
      setStatus(`指读单位：${names[pointer.unit] || pointer.unit}`, { speak: true });
      return;
    }

    const sensitivityButton = event.target.closest("[data-gesture-sensitivity]");
    if (sensitivityButton) {
      event.preventDefault();
      gesture.sensitivity = sensitivityButton.dataset.gestureSensitivity;
      try {
        localStorage.setItem("paperpal.v2.gestureSensitivity", gesture.sensitivity);
      } catch {
        /* 忽略 */
      }
      applyPrefs();
      const names = { low: "低", mid: "中", high: "高" };
      setStatus(`手势灵敏度：${names[gesture.sensitivity] || gesture.sensitivity}`, { speak: true });
      return;
    }

    const toggle = event.target.closest("[data-toggle]");
    if (toggle) {
      const name = toggle.dataset.toggle;
      const body = $(`#panel-${name}`);
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!expanded));
      if (body) body.hidden = expanded;
      vibrate(8);
      if (!expanded) {
        if (name === "notes") renderNotes();
        if (name === "books") renderBooks();
        if (name === "devices") renderDevices();
        if (name === "phone") void loadPhone();
      }
      return;
    }
    const actionButton = event.target.closest("[data-action]");
    if (actionButton) {
      event.preventDefault();
      vibrate(8);
      handleAction(actionButton.dataset.action);
    }
  });

  $("#pageInput")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void capturePage(file);
  });

  $("#importInput")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void importBackup(file);
  });

  $("#rateInput")?.addEventListener("input", (event) => {
    const value = Number(event.target.value);
    const out = $("#rateOut");
    if (out) out.textContent = `${value.toFixed(1)}×`;
    void updateSetting({ voice_rate: value });
  });

  $("#fontInput")?.addEventListener("input", (event) => {
    const value = Number(event.target.value);
    const out = $("#fontOut");
    if (out) out.textContent = `${Math.round(value * 100)}%`;
    void updateSetting({ font_scale: value });
  });

  // 键盘 / 翻页器 / 耳机按键
  input.attach({
    onAction: (action) => {
      if (action === "next") step(1);
      else if (action === "prev") step(-1);
      else if (action === "toggle") togglePlay();
      else if (action === "note") void addNote();
      else if (action === "repeat") repeatLine();
      else if (action === "back") showScreen("read");
    },
    onEvent: (entry) => {
      if (!entry) return;
      if (pairingPhase === "waiting" && entry.source && entry.source !== "系统") {
        noteDetected(entry.source, entry.label);
      }
    },
  });
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                        */
/* -------------------------------------------------------------------------- */

async function init() {
  bind();
  applyPrefs();
  renderLine();
  updatePrimary();

  try {
    await boot();
  } catch (error) {
    setStatus("连不上服务，已进入离线模式。", { speak: false });
  }

  voice.configure(state.settings);
  applyPrefs();
  await refreshNotes().catch(() => {});
  refreshCounts();
  renderBooks();
  renderNotes();
  renderDevices();

  if (state.offline && !(state.books || []).length) {
    try {
      await ensureDemoBook();
    } catch {
      /* 忽略 */
    }
  }
  const hasContent = await loadLastRead();
  void refreshStats().then(renderStats).catch(() => {});
  if (!hasContent) {
    setStatus("把书放好，点“开始自动朗读”；或去“全部功能”里拍一页。", { speak: true });
  }

  subscribe((_snapshot, reason) => {
    if (reason === "notes") refreshCounts();
    if (reason === "books") {
      refreshCounts();
      renderBooks();
    }
  });

  // 调试/自检入口：控制台里可以查看手势状态与文字地图
  window.paperpalV2 = {
    get gesture() { return gesture; },
    get engine() { return gesture.engine; },
    buildGestureMap,
    handleHandUpdate,
    get pointer() { return pointer; },
    pointerTargetFrom,
    scanPointerPage,
    handlePointerResults,
    pointerPhrase,
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && gesture.on) {
      stopGesture(true);
      setStatus("页面切到后台，手势已关闭。", { speak: false });
    }
  });

  if (location.hash === "#/all") showScreen("all");
  else showScreen("read");

  // 第一次点击时解锁语音（iOS 要求）
  window.addEventListener(
    "pointerdown",
    () => {
      voice.unlock();
    },
    { once: true }
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void init());
} else {
  void init();
}
