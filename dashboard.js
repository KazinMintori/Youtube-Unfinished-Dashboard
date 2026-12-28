import { formatAgo, formatDuration, language, t, useLanguage } from "./i18n.js";
import { fromArray, group, historyQuery } from "./library.js";
import { historyList, importArchive, publicName, readArchive, readArchiveEntry, readImport, readTakeout, saveName } from "./archive.js";

const $ = (selector) => document.querySelector(selector);
const GROUPS = ["all", "started", "middle", "ending", "members", "missing", "removed"];
const PAGE = 60;

let videos = [];
let archive = null;
let archiveAt = 0;
let archiveLoad = 0;
let historyResults = null;
let completeScan = 0;
let lastScan = null;
let scan = { running: false };
let shown = "all";
let query = "";
let sort = "recent";
let limit = PAGE;
let pending = 0;
let undo = null;
let jobs = {}; // Videos being marked as watched, as reported by the background worker.
let toastTimer;
let toastId;
const cards = new Map();
const resolvedNames = new Map();
const unnamed = new Map();
let lookups = 0;

// Resolve only cards near the viewport. A backup may contain thousands of IDs.
const visibleTitles = new IntersectionObserver((changes) => {
  for (const { target, isIntersecting } of changes) {
    const entry = target.unnamed;
    if (!entry) continue;
    if (isIntersecting && !resolvedNames.has(entry.id)) unnamed.set(entry.id, entry);
    else unnamed.delete(entry.id);
  }
  while (lookups < 3 && unnamed.size) resolveNames();
}, { rootMargin: "300px" });

async function resolveNames() {
  lookups += 1;
  try {
    while (unnamed.size) {
      const [id, entry] = unnamed.entries().next().value;
      unnamed.delete(id);
      resolvedNames.set(id, null);
      const name = await publicName(id).catch(() => null);
      if (!resolvedNames.has(id) || !name) continue;
      await saveName(entry, name).catch(() => {});
      if (!resolvedNames.has(id)) continue;
      resolvedNames.set(id, name);
      if (!entry.title) Object.assign(entry, name);
      historyResults = null;
      scheduleRender();
    }
  } finally {
    lookups -= 1;
  }
}

const send = async (message) => await chrome.runtime.sendMessage(message).catch(() => null) || { ok: false };
const isBusy = (id) => Object.hasOwn(jobs, id) && jobs[id].state !== "failed";
const isActive = (entry) => !["missing", "removed"].includes(entry.group);
const isShown = (entry, name) => name === "all" ? isActive(entry)
  : name === "members" ? isActive(entry) && entry.membersOnly === true : entry.group === name;
// For a video stopped close to its end YouTube often keeps only the bar.
const position = (entry) => entry.progress === 100 || entry.progress === null ? 0
  : entry.resumeAt || Math.floor((entry.duration * entry.progress) / 100);
const timeLeft = (entry) => entry.progress === null || entry.progress === 100 ? 0 : Math.max(0, entry.duration - position(entry));
const remaining = (job) => Math.max(0, Math.ceil((job.until - Date.now()) / 1000));

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const orders = {
  recent: (a, b) => b.watchedAt - a.watchedAt,
  oldest: (a, b) => (a.watchedAt || Infinity) - (b.watchedAt || Infinity),
  shortest: (a, b) => (timeLeft(a) || Infinity) - (timeLeft(b) || Infinity),
  furthest: (a, b) => (b.progress ?? -1) - (a.progress ?? -1),
  title: (a, b) => a.title.localeCompare(b.title, language)
};

function createCard(id) {
  const card = $("#card").content.firstElementChild.cloneNode(true);
  card.querySelector(".finish").addEventListener("click", (event) => finish(id, event.shiftKey));
  card.querySelector(".in-history").addEventListener("click", () => openHistory(id, card.videoTitle));
  card.querySelector(".erase").addEventListener("click", () => askErase(id, card.videoTitle));
  card.querySelector(".remove").addEventListener("click", () => isBusy(id) ? send({ type: "stopFinish", id }) : changeOne(id));
  // Small 16:9 image first; the larger one only for dense screens.
  const image = card.querySelector("img");
  image.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  image.srcset = `${image.src} 1x, https://i.ytimg.com/vi/${id}/hqdefault.jpg 1.5x`;
  return card;
}

function clock(seconds) {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  if (!parts[0]) parts.shift();
  return parts.map((part, index) => index ? String(part).padStart(2, "0") : part).join(":");
}

function showJob(card, job) {
  const left = remaining(job);
  card.querySelector(".left").textContent = job.state === "waiting" && left ? t("markIn", { time: formatDuration(left) })
    : job.state === "watching" && left ? t("markingLeft", { time: formatDuration(left) })
    : job.state === "checking" || job.state === "watching" ? t("checking") : t("marking");
}

// The clock runs in the dashboard, without writing the entire queue every second.
setInterval(() => {
  if (document.hidden) return;
  for (const [id, job] of Object.entries(jobs)) if (job.until && cards.has(id)) showJob(cards.get(id), job);
}, 1000);

function updateCard(card, entry) {
  const name = resolvedNames.get(entry.id);
  if (!entry.title && name) Object.assign(entry, name);
  if (!entry.title && !resolvedNames.has(entry.id)) {
    card.unnamed = entry;
    visibleTitles.observe(card);
  } else if (card.unnamed) {
    visibleTitles.unobserve(card);
    card.unnamed = null;
  }
  const job = jobs[entry.id];
  const busy = isBusy(entry.id);
  const inHistory = entry.group === "history";
  const signature = [language, entry.title, entry.channel, entry.progress, entry.resumeAt, entry.duration, entry.membersOnly, entry.group,
    entry.short, entry.google, entry.missingBar, job?.state, job?.reason, job?.until].join("\n");
  if (card.signature === signature) return;
  card.signature = signature;
  const title = entry.title || t("untitled");
  card.videoTitle = entry.title;
  const url = entry.short ? `https://www.youtube.com/shorts/${entry.id}`
    : `https://www.youtube.com/watch?v=${entry.id}${position(entry) ? `&t=${position(entry)}s` : ""}`;
  card.querySelectorAll("a").forEach((link) => { link.href = url; });
  card.querySelector(".title").textContent = title;
  card.querySelector(".title").title = title;
  card.querySelector(".channel").textContent = [entry.channel || (!entry.title && entry.id), entry.google && "Google Takeout"].filter(Boolean).join(" · ");
  card.querySelector(".members").hidden = !entry.membersOnly;
  card.querySelector(".members").textContent = t("membersOnly");
  card.querySelector(".length").textContent = entry.duration ? clock(entry.duration) : "";
  card.querySelector(".bar").hidden = Boolean(entry.short);
  card.querySelector(".bar > span").style.width = `${entry.progress === null ? 0 : Math.max(10, entry.progress)}%`;
  const percent = (entry.progress / 100).toLocaleString(language, { style: "percent", maximumFractionDigits: 1 });
  card.classList.toggle("busy", busy);
  card.classList.toggle("failed", job?.state === "failed");
  if (busy) showJob(card, job);
  else card.querySelector(".left").textContent = job?.state === "failed" ? t("notMarked")
    : entry.short ? "Shorts" : entry.progress === null ? t("unknown")
    : inHistory ? t(entry.missingBar ? "savedProgress" : "watched", { percent })
    : !entry.duration ? ""
    : position(entry) ? t("left", { time: formatDuration(timeLeft(entry)) })
      : t("length", { time: formatDuration(entry.duration) });
  card.querySelector(".percent").textContent = inHistory ? "" : t("watched", { percent });
  const finishButton = card.querySelector(".finish");
  finishButton.hidden = busy || !isActive(entry) || entry.short === true || (entry.progress === 100 && !entry.missingBar);
  finishButton.title = t("finish") + " (Shift + ✓: " + t("sendNow") + ")";
  finishButton.setAttribute("aria-label", t("finishTitle", { title }));
  const button = card.querySelector(".remove");
  const lookup = card.querySelector(".in-history");
  // YouTube's own search of the History leaves out members-only videos.
  lookup.hidden = busy || !inHistory || entry.membersOnly === true;
  lookup.title = t("findHistory");
  lookup.setAttribute("aria-label", t("findTitle", { title }));
  const erase = card.querySelector(".erase");
  erase.hidden = busy || !entry.membersOnly || !isActive(entry);
  erase.title = t("erase");
  erase.setAttribute("aria-label", t("eraseTitle", { title }));
  button.hidden = inHistory && !busy;
  const removed = entry.group === "removed";
  button.classList.toggle("text", removed || busy);
  button.textContent = busy ? (job.state === "waiting" ? t("undo") : t("stop")) : removed ? t("putBack") : "×";
  button.title = removed ? "" : t(busy ? "stop" : "remove");
  button.setAttribute("aria-label", t(busy ? "stopTitle" : removed ? "putBackTitle" : "removeTitle", { title }));
}

const historyFilters = {
  any: () => true,
  complete: (v) => v.progress === 100,
  partial: (v) => v.progress !== null && v.progress < 100,
  unknown: (v) => v.progress === null,
  google: (v) => v.google,
  members: (v) => v.membersOnly,
  shorts: (v) => v.short
};

async function loadHistory() {
  const version = ++archiveLoad;
  try {
    const [rows, bars] = await Promise.all([readArchive(), readBars()]);
    if (version !== archiveLoad || shown !== "history") return;
    archive = historyList(rows, bars, videos, completeScan);
    historyResults = null;
    scheduleRender();
  } catch {
    if (version !== archiveLoad) return;
    shown = "all";
    toast(t("failed"));
    scheduleRender();
  }
}

function renderList() {
  const inHistory = shown === "history";
  const filter = $("#historyFilter").value;
  const key = JSON.stringify([filter, query, sort, language]);
  if (!inHistory || key !== historyResults?.key) {
    const list = matchingVideos(inHistory, filter);
    historyResults = inHistory ? { key, list } : null;
    drawCards(list, inHistory);
  } else drawCards(historyResults.list, true);
}

function matchingVideos(inHistory, filter) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = inHistory ? historyFilters[filter] : (entry) => isShown(entry, shown);
  return (inHistory ? archive || [] : videos).filter((entry) => {
    if (!matches(entry)) return false;
    if (!words.length) return true;
    const text = `${entry.title} ${entry.channel} ${entry.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).sort(orders[sort]);
}

function drawCards(list, inHistory) {
  const grid = $("#grid");
  if (inHistory) {
    limit = Math.min(limit, Math.max(1, Math.ceil(list.length / PAGE)) * PAGE);
    $("#prev").disabled = limit === PAGE;
    $("#next").disabled = limit >= list.length;
    $("#range").textContent = archive ? t("range", { start: list.length ? limit - PAGE + 1 : 0,
      end: Math.min(limit, list.length), count: list.length }) : t("loadingHistory");
  }
  const visible = list.slice(inHistory ? limit - PAGE : 0, limit);
  const keep = new Set(visible.map((entry) => entry.id));
  for (const [id, card] of cards) {
    if (keep.has(id)) continue;
    visibleTitles.unobserve(card);
    unnamed.delete(id);
    card.remove();
    cards.delete(id);
  }
  visible.forEach((entry, index) => {
    if (!cards.has(entry.id)) cards.set(entry.id, createCard(entry.id));
    const card = cards.get(entry.id);
    updateCard(card, entry);
    if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index] || null);
  });
  $("#more").hidden = inHistory || list.length <= limit;

  const first = !inHistory && !videos.length && lastScan?.outcome !== "complete";
  $("#empty").hidden = list.length > 0 || (scan.running && !videos.length) || (inHistory && !archive);
  $("#empty h2").hidden = !first;
  $("#empty p").textContent = t(first ? "firstText" : query.trim() || inHistory ? "noMatch" : "noneText");
}

function renderGroups() {
  const counts = Object.fromEntries(GROUPS.map((name) => [name, videos.filter((entry) => isShown(entry, name)).length]));
  if (shown !== "history" && !counts[shown]) shown = "all";
  $("#tools").hidden = !videos.length && !archiveAt && !lastScan?.read;
  $("#archiveTools").hidden = shown !== "history";
  document.querySelectorAll("#groups button").forEach((button) => {
    const name = button.dataset.group;
    button.setAttribute("aria-pressed", name === shown);
    if (name === "history") return;
    button.hidden = name !== "all" && !counts[name];
    const count = document.createElement("span");
    count.textContent = counts[name].toLocaleString(language);
    button.replaceChildren(t(name), count);
  });
  const note = { members: "membersNote", missing: "missingNote", removed: "removedNote", history: "historyNote" }[shown];
  $("#note").hidden = !note;
  if (note) $("#note span").textContent = t(note);
  $("#removeAll").hidden = shown !== "missing";

  const seconds = videos.reduce((total, entry) => total + (isShown(entry, "all") ? timeLeft(entry) : 0), 0);
  $("h1").textContent = shown === "history" ? t("history") : t("headline");
  $("#summary").textContent = shown === "history" ? (archive ? t("historyTotal", { count: archive.length }) : "")
    : counts.all ? t("summary", { count: counts.all, time: formatDuration(seconds) }) : "";
}

function renderScan() {
  const button = $("#scan");
  button.textContent = t(scan.running ? "stop" : "scan");
  button.classList.toggle("primary", !scan.running);
  button.disabled = false;
  $("#activity").hidden = !scan.running;
  $("#counter").textContent = !scan.running ? "" : scan.read ? t("scanning", { read: scan.read, found: scan.found }) : t("connecting");
  $("#outcome").textContent = scan.running || !lastScan ? "" : t(lastScan.outcome, {
    ago: formatAgo(lastScan.finishedAt),
    read: lastScan.read,
    seconds: formatDuration(lastScan.seconds)
  });
  const members = videos.filter((entry) => isShown(entry, "members")).length;
  $("#members").textContent = scan.running || !members ? "" : t("membersFound", { count: members });
  $("#signIn").hidden = scan.running || lastScan?.outcome !== "signedOut";
}

function render() {
  renderScan();
  renderGroups();
  renderList();
}

function scheduleRender() {
  pending ||= requestAnimationFrame(() => {
    pending = 0;
    render();
  });
}

function translate() {
  document.documentElement.lang = language;
  document.title = t("title");
  document.querySelectorAll("[data-t]").forEach((node) => { node.textContent = t(node.dataset.t); });
  document.querySelectorAll("[data-t-label]").forEach((node) => node.setAttribute("aria-label", t(node.dataset.tLabel)));
  $("#search").placeholder = t("search");
  $("#language").value = language;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

// `action` is what the button in the message does: [name of its text, function].
function toast(text, action, id) {
  toastId = id;
  undo = action?.[1];
  $("#toast span").textContent = text;
  $("#sendNow").hidden = !id || jobs[id]?.state !== "waiting";
  $("#undo").hidden = !action;
  if (action) $("#undo").textContent = t(action[0]);
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 8000);
}

async function changeOne(id) {
  const entry = videos.find((item) => item.id === id);
  if (!entry) return;
  const next = cards.get(id)?.nextElementSibling || cards.get(id)?.previousElementSibling;
  const putBack = entry.group === "removed";
  const { ok } = await send({ type: putBack ? "putBack" : "remove", ids: [id] });
  if (!ok) return toast(t("failed"));
  if (!putBack) toast(t("removedOne", { title: entry.title || t("untitled") }), ["undo", () => send({ type: "putBack", ids: [id] })]);
  next?.querySelector(".remove").focus({ preventScroll: true });
}

async function finish(id, immediate = false) {
  if (!(await send({ type: "finish", id, immediate })).ok) toast(t("failed"));
}

// Says what has changed about the videos being marked as watched.
function announce(before, after) {
  for (const id of Object.keys({ ...before, ...after })) {
    const { state, title: name, reason } = after[id] || {};
    if (state === before[id]?.state) continue;
    const title = name || cards.get(id)?.videoTitle || resolvedNames.get(id)?.title || t("untitled");
    if (state === "waiting") toast(t("finishing", { title }), ["undo", () => send({ type: "stopFinish", id })], id);
    else if (state === "preparing" || state === "sending" || state === "checking") {
      if (toastId === id) $("#toast").hidden = true;
    } else if (state === "watching") toast(t("finishSlow", { title, time: formatDuration(remaining(after[id])) }), null, id);
    else if (state === "done") toast(t("finished", { title }), null, id);
    else if (reason === "unavailable") toast(t("finishUnavailable"), videos.find((entry) => entry.id === id)?.membersOnly
      ? ["erase", () => askErase(id, title)] : ["findHistory", () => openHistory(id, name)], id);
    else if (state === "failed") {
      toast(t(reason === "signedOut" ? "signedOut" : reason === "notRecorded" ? "finishFailed" : "finishRefused"), ["tryAgain", () => finish(id)], id);
    } else if (toastId === id && before[id].state !== "done") $("#toast").hidden = true;
  }
}

let erasing;
function askErase(id, title) {
  erasing = { id, title: title || t("untitled") };
  $("#eraseDialog p").textContent = t("eraseText", erasing);
  $("#eraseDialog").returnValue = "";
  $("#eraseDialog").showModal();
}
$("#eraseDialog").addEventListener("close", async ({ target }) => {
  if (target.returnValue !== "delete") return;
  const { id, title } = erasing;
  toast(t("erasing", { title }));
  const { ok } = await send({ type: "erase", id });
  toast(t(ok ? "erased" : "eraseFailed", { title }));
});

function openHistory(id, title) {
  const query = historyQuery(title);
  const url = "https://www.youtube.com/feed/history" + (query ? "?query=" + encodeURIComponent(query) : "");
  window.open(url + "#unfinished=" + id, "_blank", "noreferrer");
}

$("#scan").addEventListener("click", async () => {
  $("#scan").disabled = true;
  if (scan.running) $("#counter").textContent = t("stopping");
  const { ok } = await send({ type: scan.running ? "stop" : "scan" });
  if (!ok) {
    toast(t("failed"));
    renderScan();
  }
});

$("#groups").addEventListener("click", (event) => {
  const name = event.target.closest("button")?.dataset.group;
  if (!name) return;
  shown = name;
  limit = PAGE;
  if (shown === "history") loadHistory();
  else archive = null;
  render();
});

$("#historyFilter").addEventListener("change", () => {
  limit = PAGE;
  renderList();
});
for (const [button, direction] of [["#prev", -1], ["#next", 1]]) {
  $(button).addEventListener("click", () => {
    limit += direction * PAGE;
    renderList();
  });
}

$("#search").addEventListener("input", (event) => {
  query = event.target.value;
  limit = PAGE;
  scheduleRender();
});

$("#sort").addEventListener("change", (event) => {
  sort = event.target.value;
  limit = PAGE;
  render();
});

$("#removeAll").addEventListener("click", async () => {
  const ids = videos.filter((entry) => entry.group === "missing").map((entry) => entry.id);
  const { ok } = await send({ type: "remove", ids });
  toast(ok ? t("removedMany", { count: ids.length }) : t("failed"), ok && ["undo", () => send({ type: "putBack", ids })]);
});

$("#undo").addEventListener("click", () => {
  $("#toast").hidden = true;
  undo?.();
});

$("#sendNow").addEventListener("click", async () => {
  $("#toast").hidden = true;
  if (!(await send({ type: "sendNow", id: toastId })).ok) toast(t("failed"));
});

function useTheme(name) {
  document.documentElement.dataset.theme = name;
  $(`[name="theme"][value="${name}"]`).checked = true;
}

const readBars = async () => (await chrome.storage.local.get({ bars: {} })).bars;
$("#settings").addEventListener("click", async () => {
  $("#settingsDialog").showModal();
  $("#bars").textContent = t("barsKept", { count: Object.keys(await readBars()).length });
});
$(".themes").addEventListener("change", ({ target }) => {
  localStorage.theme = target.value;
  useTheme(target.value);
});

$("#export").addEventListener("click", async () => {
  const backup = { format: "youtube-unfinished-dashboard", version: 3, savedAt: new Date().toISOString(),
    videos: videos.map(({ group: _, ...entry }) => entry), bars: await readBars(), archive: await readArchive() };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: "application/json" }));
  link.download = `youtube-unfinished-${backup.savedAt.slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

$("#import").addEventListener("click", () => $("#file").click());
$("#file").addEventListener("change", async ({ target }) => {
  const [file] = target.files;
  if (!file) return;
  $("#import").disabled = $("#reset").disabled = true;
  $("#importState").hidden = false;
  try {
    const data = await readImport(file);
    const takeout = Array.isArray(data);
    const rows = takeout ? readTakeout(data) : (data.archive ?? []).map((row) => readArchiveEntry({ ...row, missingBar: true }));
    if (!rows || rows.includes(null)) throw new Error("invalid archive");
    let added = 0;
    if (!takeout) {
      // A full title index can exceed the browser's message size limit.
      const { archive: _, ...backup } = data;
      const result = await send({ type: "import", backup });
      if (!result.ok) throw new Error("invalid backup");
      added = result.added;
    }
    if (rows.length) {
      const imported = await importArchive(rows);
      resolvedNames.clear();
      if (takeout) added = imported;
      await chrome.storage.local.set({ archiveAt: Date.now() });
    }
    $("#settingsDialog").close();
    if (takeout) {
      $("#search").value = query = "";
      $("#historyFilter").value = "any";
      $('[data-group="history"]').click();
    }
    toast(t("imported", { count: added }));
  } catch {
    $("#settingsDialog").close();
    toast(t("importFailed"));
  } finally {
    $("#import").disabled = $("#reset").disabled = false;
    $("#importState").hidden = true;
    target.value = "";
  }
});

$("#reset").addEventListener("click", () => {
  $("#resetDialog").returnValue = "";
  $("#resetDialog").showModal();
});
$("#resetDialog").addEventListener("close", async ({ target }) => {
  if (target.returnValue !== "delete") return;
  $("#settingsDialog").close();
  if (!(await send({ type: "reset" })).ok) return toast(t("failed"));
  resolvedNames.clear();
  unnamed.clear();
  localStorage.clear();
  useTheme("red");
});

$("#language").addEventListener("change", ({ target }) => chrome.storage.local.set({ settings: { language: target.value } }));

const nearEnd = new IntersectionObserver((entries) => {
  if (shown === "history" || !entries.at(-1).isIntersecting) return;
  limit += PAGE;
  renderList();
  // Observing again reports the position once more, in case the screen is still not full.
  nearEnd.unobserve($("#more"));
  nearEnd.observe($("#more"));
}, { rootMargin: "800px" });
nearEnd.observe($("#more"));

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function classify() {
  videos.forEach((entry) => { entry.group = group(entry, completeScan); });
}

function readState({ videos: list, completeScan: complete, lastScan: last, settings, scan: status, finishing, archiveAt: updated }) {
  if (list !== undefined) videos = [...fromArray(list.newValue).values()];
  if (complete !== undefined) completeScan = complete.newValue || 0;
  if (last !== undefined) lastScan = last.newValue || null;
  if (status !== undefined) scan = status.newValue || { running: false };
  if (finishing !== undefined) jobs = finishing.newValue || {};
  if (updated !== undefined) archiveAt = updated.newValue || 0;
  if (list !== undefined || complete !== undefined) classify();
  if (settings !== undefined) {
    useLanguage(settings.newValue?.language);
    translate();
  }
}

chrome.storage.onChanged.addListener((changes) => {
  readState(changes);
  if (shown === "history" && (changes.archiveAt || changes.videos || changes.bars || changes.lastScan)) {
    if (!archiveAt && !videos.length && !lastScan) {
      archive = null;
      shown = "all";
    } else if (!scan.running || changes.lastScan) loadHistory();
  }
  scheduleRender();
  if (changes.finishing) announce(changes.finishing.oldValue || {}, jobs);
});

const stored = {
  ...await chrome.storage.local.get({ videos: [], completeScan: 0, lastScan: null, settings: {}, archiveAt: 0 }),
  ...await chrome.storage.session.get({ scan: { running: false }, finishing: {} })
};
useTheme(document.documentElement.dataset.theme);
readState(Object.fromEntries(Object.entries(stored).map(([key, value]) => [key, { newValue: value }])));
render();

if (scan.running || Object.keys(jobs).length) send({ type: "resume" });

// Coming back from a video shows at once what was watched. YouTube needs a few
// seconds to record the end of a video, so look a second time shortly after.
let lookAgain;
function refresh() {
  if (document.visibilityState !== "visible") return;
  send({ type: "refresh" });
  clearTimeout(lookAgain);
  lookAgain = setTimeout(send, 6000, { type: "refresh" });
}
refresh();
addEventListener("focus", refresh);
document.addEventListener("visibilitychange", refresh);
setInterval(() => { if (document.visibilityState === "visible") send({ type: "refresh" }); }, 60000);
