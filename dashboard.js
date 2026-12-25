import { formatAgo, formatDuration, language, t, useLanguage } from "./i18n.js";
import { fromArray, group } from "./library.js";

const $ = (selector) => document.querySelector(selector);
const GROUPS = ["all", "started", "middle", "ending", "members", "missing", "removed"];
const PAGE = 60;

let videos = [];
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
const cards = new Map();

const send = async (message) => await chrome.runtime.sendMessage(message).catch(() => null) || { ok: false };
const isBusy = (id) => jobs[id] !== undefined && jobs[id].state !== "failed";
const isActive = (entry) => !["missing", "removed"].includes(entry.group);
const isShown = (entry, name) => name === "all" ? isActive(entry)
  : name === "members" ? isActive(entry) && entry.membersOnly === true : entry.group === name;
// For a video stopped close to its end YouTube often keeps only the bar.
const position = (entry) => entry.resumeAt || Math.floor((entry.duration * entry.progress) / 100);
const timeLeft = (entry) => Math.max(0, entry.duration - position(entry));

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const orders = {
  recent: (a, b) => b.watchedAt - a.watchedAt,
  shortest: (a, b) => (timeLeft(a) || Infinity) - (timeLeft(b) || Infinity),
  furthest: (a, b) => b.progress - a.progress,
  title: (a, b) => a.title.localeCompare(b.title, language)
};

function createCard(id) {
  const card = $("#card").content.firstElementChild.cloneNode(true);
  card.querySelector(".finish").addEventListener("click", () => finish(id));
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

function updateCard(card, entry) {
  const job = jobs[entry.id];
  const busy = isBusy(entry.id);
  const signature = [language, entry.title, entry.channel, entry.progress, entry.resumeAt, entry.duration, entry.membersOnly, entry.group, job?.state, job?.left].join("\n");
  if (card.signature === signature) return;
  card.signature = signature;
  const title = entry.title || t("untitled");
  const url = `https://www.youtube.com/watch?v=${entry.id}${position(entry) ? `&t=${position(entry)}s` : ""}`;
  card.querySelectorAll("a").forEach((link) => { link.href = url; });
  card.querySelector(".title").textContent = title;
  card.querySelector(".title").title = title;
  card.querySelector(".channel").textContent = entry.channel;
  card.querySelector(".members").hidden = !entry.membersOnly;
  card.querySelector(".members").textContent = t("membersOnly");
  card.querySelector(".length").textContent = entry.duration ? clock(entry.duration) : "";
  card.querySelector(".bar > span").style.width = `${Math.max(2, entry.progress)}%`;
  const percent = (entry.progress / 100).toLocaleString(language, { style: "percent" });
  card.classList.toggle("busy", busy);
  card.classList.toggle("failed", job?.state === "failed");
  card.querySelector(".left").textContent = job?.state === "failed" ? t("notMarked")
    : job?.left ? t("markingLeft", { time: formatDuration(job.left) })
    : busy ? t("marking")
    : !entry.duration ? ""
    : position(entry) ? t("left", { time: formatDuration(timeLeft(entry)) })
      : t("length", { time: formatDuration(entry.duration) });
  card.querySelector(".percent").textContent = t("watched", { percent });
  const finishButton = card.querySelector(".finish");
  finishButton.hidden = busy || !isActive(entry);
  finishButton.title = t("finish");
  finishButton.setAttribute("aria-label", t("finishTitle", { title }));
  const button = card.querySelector(".remove");
  const removed = entry.group === "removed";
  button.classList.toggle("text", removed);
  button.textContent = removed ? t("putBack") : "×";
  button.title = removed ? "" : t(busy ? "stop" : "remove");
  button.setAttribute("aria-label", t(busy ? "stopTitle" : removed ? "putBackTitle" : "removeTitle", { title }));
}

function renderList() {
  const words = query.toLocaleLowerCase(language).split(/\s+/).filter(Boolean);
  const list = videos.filter((entry) => {
    if (!isShown(entry, shown)) return false;
    const text = `${entry.title} ${entry.channel}`.toLocaleLowerCase(language);
    return words.every((word) => text.includes(word));
  }).sort(orders[sort]);

  const grid = $("#grid");
  const visible = list.slice(0, limit);
  const keep = new Set(visible.map((entry) => entry.id));
  for (const [id, card] of cards) {
    if (keep.has(id)) continue;
    card.remove();
    cards.delete(id);
  }
  visible.forEach((entry, index) => {
    if (!cards.has(entry.id)) cards.set(entry.id, createCard(entry.id));
    const card = cards.get(entry.id);
    updateCard(card, entry);
    if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index] || null);
  });
  $("#more").hidden = list.length <= limit;

  const first = !videos.length && lastScan?.outcome !== "complete";
  $("#empty").hidden = list.length > 0 || (scan.running && !videos.length);
  $("#empty h2").hidden = !first;
  $("#empty p").textContent = t(first ? "firstText" : words.length ? "noMatch" : "noneText");
}

function renderGroups() {
  const counts = Object.fromEntries(GROUPS.map((name) => [name, videos.filter((entry) => isShown(entry, name)).length]));
  if (!counts[shown]) shown = "all";
  $("#tools").hidden = !videos.length;
  document.querySelectorAll("#groups button").forEach((button) => {
    const name = button.dataset.group;
    button.hidden = name !== "all" && !counts[name];
    button.setAttribute("aria-pressed", name === shown);
    const count = document.createElement("span");
    count.textContent = counts[name].toLocaleString(language);
    button.replaceChildren(t(name), count);
  });
  const note = { members: "membersNote", missing: "missingNote", removed: "removedNote" }[shown];
  $("#note").hidden = !note;
  if (note) $("#note span").textContent = t(note);
  $("#removeAll").hidden = shown !== "missing";

  const seconds = videos.reduce((total, entry) => total + (isShown(entry, "all") ? timeLeft(entry) : 0), 0);
  $("#summary").textContent = counts.all ? t("summary", { count: counts.all, time: formatDuration(seconds) }) : "";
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
function toast(text, action) {
  undo = action?.[1];
  $("#toast span").textContent = text;
  $("#undo").hidden = !action;
  if (action) $("#undo").textContent = t(action[0]);
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 8000);
}

async function changeOne(id) {
  const entry = videos.find((item) => item.id === id);
  const next = cards.get(id)?.nextElementSibling || cards.get(id)?.previousElementSibling;
  const putBack = entry.group === "removed";
  const { ok } = await send({ type: putBack ? "putBack" : "remove", ids: [id] });
  if (!ok) return toast(t("failed"));
  if (!putBack) toast(t("removedOne", { title: entry.title || t("untitled") }), ["undo", () => send({ type: "putBack", ids: [id] })]);
  next?.querySelector(".remove").focus({ preventScroll: true });
}

async function finish(id) {
  if (!(await send({ type: "finish", id })).ok) toast(t("failed"));
}

// Says what has changed about the videos being marked as watched.
function announce(before, after) {
  for (const id of Object.keys({ ...before, ...after })) {
    const { state, title: name, left, reason } = after[id] || {};
    if (state === before[id]?.state) continue;
    const title = name || t("untitled");
    if (state === "waiting") toast(t("finishing", { title }), ["undo", () => send({ type: "stopFinish", id })]);
    else if (state === "sending") toast(t("finishing", { title }));
    else if (state === "watching") toast(t("finishSlow", { title, time: formatDuration(left) }));
    else if (state === "done") toast(t("finished", { title }));
    else if (reason === "unavailable") toast(t("finishUnavailable"), ["removeOne", () => changeOne(id)]);
    else if (reason === "tooLong") toast(t("finishTooLong"), ["removeOne", () => changeOne(id)]);
    else if (state === "failed") {
      toast(t(reason === "signedOut" ? "signedOut" : reason === "notRecorded" ? "finishFailed" : "finishRefused"), ["tryAgain", () => finish(id)]);
    } else if (before[id].state === "waiting") $("#toast").hidden = true;
  }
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
  render();
});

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
  undo();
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
  const backup = { format: "youtube-unfinished-dashboard", version: 2, savedAt: new Date().toISOString(),
    videos: videos.map(({ group: _, ...entry }) => entry), bars: await readBars() };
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
  const backup = await file.text().then(JSON.parse).catch(() => null);
  const { ok, added } = await send({ type: "import", backup });
  $("#settingsDialog").close(); // The message would be covered by the dialog.
  toast(ok ? t("imported", { count: added }) : t("importFailed"));
  target.value = "";
});

$("#reset").addEventListener("click", () => {
  $("#resetDialog").returnValue = "";
  $("#resetDialog").showModal();
});
$("#resetDialog").addEventListener("close", async ({ target }) => {
  if (target.returnValue !== "delete") return;
  $("#settingsDialog").close();
  if (!(await send({ type: "reset" })).ok) return toast(t("failed"));
  localStorage.clear();
  useTheme("red");
});

$("#language").addEventListener("change", ({ target }) => chrome.storage.local.set({ settings: { language: target.value } }));

const nearEnd = new IntersectionObserver((entries) => {
  if (!entries.at(-1).isIntersecting) return;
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

function readState({ videos: list, completeScan: complete, lastScan: last, settings, scan: status, finishing }) {
  if (list !== undefined) videos = [...fromArray(list.newValue).values()];
  if (complete !== undefined) completeScan = complete.newValue || 0;
  if (last !== undefined) lastScan = last.newValue || null;
  if (status !== undefined) scan = status.newValue || { running: false };
  if (finishing !== undefined) jobs = finishing.newValue || {};
  if (list !== undefined || complete !== undefined) classify();
  if (settings !== undefined) {
    useLanguage(settings.newValue?.language);
    translate();
  }
}

chrome.storage.onChanged.addListener((changes) => {
  readState(changes);
  scheduleRender();
  if (changes.finishing) announce(changes.finishing.oldValue || {}, jobs);
});

const stored = {
  ...await chrome.storage.local.get({ videos: [], completeScan: 0, lastScan: null, settings: {} }),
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
