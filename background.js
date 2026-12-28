import { allowRequests, createApi, eraseViews, pause, ScanError, view } from "./marking.js";
import { readHistory } from "./history.js";
import { clearArchive, findArchived, forgetVideo, noteVideos, readArchiveEntry } from "./archive.js";
import { addBars, applyPage, fromArray, importBackup, noteBars, pageTime, putBack, remove, toArray } from "./library.js";

const UNDO_MS = 1500;
const SAVE_INTERVAL_MS = 1500;
const STATUS_INTERVAL_MS = 200;
const STALE_MS = 120000;

let scan = null; // The running scan: { controller, reading }.
let refreshing = null;
let refreshedAt = 0;
const finishing = new Map(); // id -> { controller, sendNow } while a job is running.
const watched = new Map(); // Confirmed full bars can outlive the worker.
const jobs = chrome.storage.session.get({ finishing: {}, confirmed: {} }).then((stored) => {
  for (const [id, time] of Object.entries(stored.confirmed)) {
    if (Date.now() - time < STALE_MS) watched.set(id, time);
  }
  return Object.assign(Object.create(null), stored.finishing);
});
const bars = new Map(); // Loaded together with the library.
const pendingTitles = new Map();
let barsChanged = false;
const library = chrome.storage.local.get(["videos", "bars"]).then(async (stored) => {
  await jobs;
  const videos = fromArray(stored.videos);
  addBars(bars, stored.bars, toArray(videos));
  return videos;
});

// A video can appear on several days. Keep its newest row, even when pages arrive
// out of order. Never turn a stale reply into evidence of a full bar.
function takePage(videos, page, seen, latest) {
  const rows = page.videos.filter((video, index) => {
    const { id, progress } = video;
    if (latest.get(id) >= page.from) return false;
    latest.set(id, page.from);
    if (finishing.has(id)) {
      const entry = videos.get(id);
      if (entry) entry.seen = Math.max(seen, entry.seen);
      return false;
    }
    if (progress !== 100 && Date.now() - watched.get(id) < STALE_MS) return false;
    video.watchedAt = pageTime(page, index);
    const row = readArchiveEntry({ ...video, seen, missingBar: progress === null });
    if (row) pendingTitles.set(id, row);
    return true;
  });
  for (const id of page.shorts) {
    if (!id || latest.has(id) || pendingTitles.has(id)) continue;
    const row = readArchiveEntry({ id, title: page.shortTitles?.[id] || id, watchedAt: page.from, seen, short: true, missingBar: true });
    if (row) pendingTitles.set(id, row);
  }
  applyPage(videos, { ...page, videos: rows }, seen);
  if (noteBars(bars, rows)) barsChanged = true;
}

async function save(extra = {}, flushBars = false) {
  const rows = [...pendingTitles.values()];
  if (pendingTitles.size) {
    pendingTitles.clear();
    try {
      await noteVideos(rows);
      extra.archiveAt = Date.now();
    } catch (error) {
      for (const row of rows) if (!pendingTitles.has(row.id)) pendingTitles.set(row.id, row);
      throw error;
    }
  }
  const videos = toArray(await library);
  const changed = barsChanged && (flushBars || !scan?.reading);
  if (changed) barsChanged = false;
  try {
    await chrome.storage.local.set({ videos, ...(changed ? { bars: Object.fromEntries(bars) } : {}), ...extra });
    // A scan can see the confirmation after polling has already timed out.
    const all = await jobs;
    let cleared = false;
    for (const { id, missingBar } of rows) {
      if (!missingBar && bars.get(id) === 100 && all[id]?.state === "failed") {
        delete all[id];
        cleared = true;
      }
    }
    if (cleared) await chrome.storage.session.set({ finishing: all });
  } catch (error) {
    barsChanged ||= changed;
    throw error;
  }
}

// The browser suspends an idle worker after 30 seconds. The alarm continues the
// work if the worker is ended anyway, whether or not the dashboard is open.
let working = 0;
let keepAlive;
function stayAwake() {
  working += 1;
  if (working > 1) return;
  keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  chrome.alarms.create("resume", { periodInMinutes: 0.5 });
}
async function clearIdleAlarm() {
  if (working) return;
  const { scan: status } = await chrome.storage.session.get("scan");
  const unfinished = Object.values(await jobs).some((job) => !["failed", "done"].includes(job.state));
  if (!working && !status?.running && !unfinished) await chrome.alarms.clear("resume");
}
function rest() {
  working -= 1;
  if (working) return;
  clearInterval(keepAlive);
  return clearIdleAlarm();
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

async function runScan() {
  const startedAt = Date.now();
  const controller = new AbortController();
  const { signal } = controller;
  scan = { controller, reading: true };
  const videos = await library;
  const { completeScan = 0 } = await chrome.storage.local.get("completeScan");
  const listed = [...videos.values()].filter((entry) => entry.removedAt === undefined && entry.seen >= completeScan).map((entry) => entry.id);
  const read = new Map();
  let withProgress = false;
  let lastSave = startedAt;
  let lastStatus = 0;
  let writes = Promise.resolve();

  const found = () => videos.values().reduce((total, entry) => total + (entry.seen === startedAt && entry.removedAt === undefined ? 1 : 0), 0);
  const report = () => chrome.storage.session.set({ scan: { running: true, startedAt, read: read.size, found: found() } });
  chrome.action.setBadgeBackgroundColor({ color: "#5f6368" });
  chrome.action.setBadgeText({ text: "…" });

  let outcome;
  try {
    await report();
    await allowRequests();
    const api = createApi(signal);
    const { complete } = await readHistory({
      request: (...query) => api.call("browse", ...query),
      onPage: (page) => {
        if (signal.aborted) return;
        takePage(videos, page, startedAt, read);
        for (const video of page.videos) {
          withProgress ||= video.progress !== null;
        }
        const now = Date.now();
        if (now - lastStatus >= STATUS_INTERVAL_MS) {
          lastStatus = now;
          writes = writes.then(report);
        }
        if (now - lastSave >= SAVE_INTERVAL_MS) {
          lastSave = now;
          writes = writes.then(() => save());
        }
      }
    });
    outcome = signal.aborted ? "stopped" : !read.size ? "empty" : !withProgress ? "noProgress"
      : complete ? "complete" : "incomplete";
    // Half of the list cannot leave a History between two scans. Rather doubt the scan.
    const lost = listed.filter((id) => videos.get(id)?.seen < startedAt).length;
    if (outcome === "complete" && lost > 10 && lost > listed.length / 2) outcome = "incomplete";
  } catch (error) {
    outcome = signal.aborted ? "stopped" : error instanceof ScanError ? error.message
      : error.message === "signedOut" ? "signedOut" : "unreadable";
    if (outcome === "unreadable") console.error(error);
  }
  controller.abort(); // Ends requests other lanes still have open.
  await writes.catch(() => {});
  scan.reading = false;
  const lastScan = { outcome, finishedAt: Date.now(), seconds: (Date.now() - startedAt) / 1000, read: read.size };
  // Only a complete scan proves that a saved video has left the History.
  await save({ lastScan, ...(outcome === "complete" ? { completeScan: startedAt } : {}) });
  await chrome.storage.session.set({ scan: { running: false } });
  chrome.action.setBadgeText({ text: "" });
  scan = null;
}

function startScan() {
  if (scan) return;
  stayAwake();
  runScan().catch(async (error) => {
    console.error(error);
    scan = null;
    chrome.action.setBadgeText({ text: "" });
    await chrome.storage.session.set({ scan: { running: false } });
  }).finally(rest);
}

// Called by the alarm and by a dashboard that opens. If the browser ended this
// worker in the meantime, unfinished work begins again; a scan's results are saved.
async function resume() {
  const { scan: status } = await chrome.storage.session.get("scan");
  if (status?.running) startScan();
  for (const [id, job] of Object.entries(await jobs)) {
    if (job.state === "done") await setJob(id, null);
    else if (job.state !== "failed") finish(id, job);
  }
  await clearIdleAlarm();
}
chrome.alarms.onAlarm.addListener(resume);

// ---------------------------------------------------------------------------
// Keeping the list current between scans
// ---------------------------------------------------------------------------

// Reads what was watched since the last scan or update, usually one page.
async function readNews(signal, attempts) {
  await allowRequests();
  const videos = await library;
  const { newsRead = 0, completeScan = 0 } = await chrome.storage.local.get(["newsRead", "completeScan"]);
  const startedAt = Date.now();
  const last = Math.max(newsRead, completeScan);
  const api = createApi(signal, attempts);
  const read = new Map();
  await readHistory({
    request: (...query) => api.call("browse", ...query),
    // An entry keeps the time at which watching began, so look half a day further back.
    since: last ? Math.floor(last / 1000) - 43200 : Infinity,
    onPage: (page) => takePage(videos, page, startedAt, read)
  });
  await save({ newsRead: startedAt });
}

// Asked for whenever the dashboard comes into view. Failures wait for the next time.
async function refresh() {
  const { lastScan } = await chrome.storage.local.get("lastScan");
  if (!lastScan || scan || refreshing || Date.now() - refreshedAt < 3000) return;
  refreshedAt = Date.now();
  refreshing = readNews(new AbortController().signal, 2).catch(() => {});
  await refreshing;
  refreshing = null;
}

// ---------------------------------------------------------------------------
// Marking a video as watched
// ---------------------------------------------------------------------------

async function setJob(id, job) {
  const all = await jobs;
  if (job) all[id] = { ...job, title: job.title ?? all[id]?.title ?? (await library).get(id)?.title ?? "" };
  else delete all[id];
  await chrome.storage.session.set({ finishing: all });
}

async function finish(id, previous, immediate = false) {
  if (finishing.has(id)) return;
  const controller = new AbortController();
  const { signal } = controller;
  const { promise: nowRequested, resolve: sendNow } = Promise.withResolvers();
  finishing.set(id, { controller, sendNow });
  stayAwake();
  try {
    const videos = await library;
    const active = videos.get(id);
    const saved = !active?.title ? await findArchived(id) : null;
    const entry = active ?? saved ?? (bars.has(id) ? { id, title: "" } : null);
    if (active && saved?.title) {
      active.title = saved.title;
      active.channel ||= saved.channel;
    }
    signal.throwIfAborted();
    if (!entry || entry.short) return await setJob(id, null);
    let ready;
    if (!previous || previous.state === "waiting") {
      if (!immediate) {
        const until = previous?.until ?? Date.now() + UNDO_MS;
        await setJob(id, { state: "waiting", until, title: entry.title });
        ready = async () => {
          await Promise.race([pause(until - Date.now(), signal), nowRequested]);
          signal.throwIfAborted();
          await setJob(id, { state: "preparing", title: entry.title });
        };
      } else await setJob(id, { state: "preparing", title: entry.title });
    }
    signal.throwIfAborted();
    await allowRequests();
    if (!await view(entry, signal, { previous, ready, setJob })) throw new ScanError("notRecorded");
    signal.throwIfAborted();
    const now = Date.now();
    for (const [key, time] of watched) if (now - time >= STALE_MS) watched.delete(key);
    watched.set(id, now);
    videos.delete(id);
    bars.set(id, 100);
    pendingTitles.set(id, readArchiveEntry({ ...entry, watchedAt: now / 1000, seen: now, missingBar: false, google: false }));
    barsChanged = true;
    await save({}, true);
    await chrome.storage.session.set({ confirmed: Object.fromEntries(watched) });
    await setJob(id, { state: "done" });
    await setJob(id, null);
  } catch (error) {
    const reason = error instanceof ScanError || error.message === "signedOut" ? error.message : "refused";
    await setJob(id, signal.aborted ? null : { state: "failed", reason });
  } finally {
    finishing.delete(id);
    rest();
  }
}

// Only for videos the account cannot open, which can never be marked as watched.
async function erase(id) {
  const videos = await library;
  const entry = videos.get(id) ?? await findArchived(id);
  if (!entry?.membersOnly || finishing.has(id)) return { ok: false };
  stayAwake();
  try {
    await allowRequests();
    if (!await eraseViews(entry, new AbortController().signal)) return { ok: false };
    watched.set(id, Date.now()); // A server that is behind must not bring it back.
    videos.delete(id);
    bars.delete(id);
    barsChanged = true;
    pendingTitles.delete(id);
    await forgetVideo(id);
    await setJob(id, null);
    await save({ archiveAt: Date.now() }, true);
    await chrome.storage.session.set({ confirmed: Object.fromEntries(watched) });
  } finally {
    rest();
  }
}

async function stopFinish(id) {
  const all = await jobs;
  const controller = finishing.get(id)?.controller;
  if (controller) controller.abort(new Error("stopped"));
  else if (all[id]) {
    await setJob(id, null);
    await clearIdleAlarm();
  }
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const actions = {
  scan: () => startScan(),
  stop: () => scan?.controller.abort(new Error("stopped")),
  resume,
  refresh,
  // Asked by YouTube's own pages. While YouTube is used, new bars are noted once an hour.
  async bars({ ids }) {
    await library;
    const { newsRead = 0 } = await chrome.storage.local.get("newsRead");
    if (Date.now() - Math.max(newsRead, refreshedAt) > 3600000) refresh();
    return Object.fromEntries(ids.filter((id) => bars.has(id)).map((id) => [id, bars.get(id)]));
  },
  async finish({ id, immediate }) {
    if (typeof id !== "string" || !/^[\w-]{11}$/.test(id)) return { ok: false };
    const current = (await jobs)[id];
    if (!current || current.state === "failed") finish(id, null, immediate === true);
  },
  async sendNow({ id }) {
    const job = (await jobs)[id];
    if (job?.state !== "waiting") return;
    const active = finishing.get(id);
    if (active) active.sendNow();
    else finish(id, { ...job, until: Date.now() });
  },
  stopFinish: ({ id }) => stopFinish(id),
  erase: ({ id }) => erase(id),
  async remove({ ids }) {
    const videos = await library;
    await Promise.all(ids.map(stopFinish));
    ids.forEach((id) => remove(videos, id));
    await save();
  },
  async putBack({ ids }) {
    const videos = await library;
    ids.forEach((id) => putBack(videos, id));
    await save();
  },
  async import({ backup }) {
    const added = importBackup(await library, backup);
    if (added === null) return { ok: false };
    addBars(bars, backup.bars, backup.videos);
    barsChanged = true;
    await save({ archiveAt: Date.now() });
    return { ok: true, added };
  },
  async reset() {
    scan?.controller.abort(new Error("stopped"));
    for (const { controller } of finishing.values()) controller.abort(new Error("stopped"));
    while (scan || finishing.size) await new Promise((resolve) => setTimeout(resolve, 20));
    await refreshing; // It would save its results again.
    (await library).clear();
    pendingTitles.clear();
    await clearArchive();
    bars.clear();
    barsChanged = false;
    watched.clear();
    const all = await jobs;
    for (const id of Object.keys(all)) delete all[id];
    await chrome.storage.session.remove(["finishing", "confirmed", "scan"]);
    await chrome.alarms.clear("resume");
    await chrome.storage.local.clear();
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = Object.hasOwn(actions, message?.type) && actions[message.type];
  if (!action || sender.id !== chrome.runtime.id) return;
  if (message.type !== "bars" && sender.origin !== location.origin) return; // YouTube's pages may only read.
  Promise.resolve(action(message)).then((result) => sendResponse(result || { ok: true }),
    (error) => { console.error(error); sendResponse({ ok: false }); });
  return true;
});

async function openDashboard() {
  const [open] = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  if (!open) return chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  await chrome.tabs.update(open.tabId, { active: true });
  await chrome.windows.update(open.windowId, { focused: true });
}
chrome.action.onClicked.addListener(openDashboard);

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Left behind by version 2.
  await chrome.storage.local.remove(["scanControl", "scanState", "scanLiveResults", "scanRecoveryCheckpoint",
    "scanCompletedMarker", "scanAutoCheckpoint", "dismissedIds", "lastScanAt", "lastPartialScanAt"]);
  if (reason === "install") await openDashboard();
});
