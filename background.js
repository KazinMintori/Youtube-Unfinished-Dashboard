import { readHistory } from "./history.js";
import { addBars, applyPage, fromArray, importBackup, noteBars, putBack, remove, toArray } from "./library.js";

const YOUTUBE = "https://www.youtube.com";
const UNDO_MS = 5000;
const SAVE_INTERVAL_MS = 1500;
const STATUS_INTERVAL_MS = 200;
const MAX_ATTEMPTS = 7;
const REQUEST_TIMEOUT_MS = 25000;
const LONGEST_REPORT = 3600; // Seconds. YouTube ignores reports that cover several hours at once,
const LONGEST_VIDEO = 86400; // and records no position beyond the first 24 hours of a video.
const LONGEST_REAL_TIME = 1800; // Songs are short. Longer videos do not need the time to pass.

let scan = null; // The running scan: { controller, reading }.
let refreshing = null;
let refreshedAt = 0;
const finishing = new Map(); // id -> AbortController of each video being marked as watched.
const bars = new Map(); // Loaded together with the library.
let barsChanged = false;
const library = chrome.storage.local.get(["videos", "bars"]).then((stored) => {
  const videos = fromArray(stored.videos);
  addBars(bars, stored.bars, toArray(videos));
  return videos;
});
// What the dashboard shows about them: { id: { state, title, left?, reason? } }
// where state is waiting, sending, watching, failed or, for a moment, done.
const watched = new Map(); // id -> when its full bar was seen in the History.
const jobs = chrome.storage.session.get({ finishing: {} }).then((stored) => stored.finishing);

// For a moment after a change, some of YouTube's servers still answer with the old bar.
function takePage(videos, page, seen) {
  for (const video of page.videos) if (Date.now() - watched.get(video.id) < 120000) video.progress = 100;
  applyPage(videos, page, seen);
  if (noteBars(bars, page.videos)) barsChanged = true;
}

async function save(extra = {}) {
  const videos = toArray(await library);
  const changed = barsChanged && !scan?.reading; // A scan saves them once, at its end.
  if (changed) barsChanged = false;
  await chrome.storage.local.set({ videos, ...(changed ? { bars: Object.fromEntries(bars) } : {}), ...extra });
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
function rest() {
  working -= 1;
  if (working) return;
  clearInterval(keepAlive);
  chrome.alarms.clear("resume");
}

// ---------------------------------------------------------------------------
// Talking to YouTube
// ---------------------------------------------------------------------------

class ScanError extends Error {}

// YouTube refuses API calls whose Origin is an extension.
async function allowRequests() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      action: { type: "modifyHeaders", requestHeaders: [{ header: "origin", operation: "set", value: YOUTUBE }] },
      condition: {
        regexFilter: "^https://www\\.youtube\\.com/(youtubei|api/stats)/",
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ["xmlhttprequest"]
      }
    }]
  });
}

// The page's settings come before its content, so the rest of the download is
// cancelled as soon as they have arrived.
async function openSession(signal) {
  const response = await fetch(`${YOUTUBE}/feed/history`, {
    credentials: "include", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
  });
  if (response.type === "opaqueredirect") throw new ScanError("signedOut");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += value;
    const settings = html.indexOf('"SESSION_INDEX":');
    if (settings >= 0 && html.indexOf("</script>", settings) >= 0) break;
  }
  reader.cancel().catch(() => {});

  const setting = (name) => new RegExp(`"${name}":(?!null)"?([^",}]+)`).exec(html)?.[1];
  if (setting("LOGGED_IN") !== "true") throw new ScanError("signedOut");
  const clientVersion = setting("INNERTUBE_CLIENT_VERSION");
  if (!clientVersion) throw new ScanError("unreadable");
  return {
    client: { clientName: "WEB", clientVersion, hl: setting("HL") || "en", gl: setting("GL") || "US" },
    account: setting("SESSION_INDEX") || "0",
    channel: setting("DELEGATED_SESSION_ID")
  };
}

// The signature YouTube's own pages attach to every request. The cookie itself
// is only read here, hashed, and never stored.
async function sign() {
  let cookie = null;
  for (const name of ["SAPISID", "__Secure-3PAPISID"]) cookie ||= await chrome.cookies.get({ url: YOUTUBE, name });
  if (!cookie) throw new ScanError("signedOut");
  const time = Math.floor(Date.now() / 1000);
  const hash = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${time} ${cookie.value} ${YOUTUBE}`));
  return `SAPISIDHASH ${time}_${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

async function withRetries(work, signal, attempts) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof ScanError || error.badMask) throw error;
      if (attempt === attempts) throw new ScanError(navigator.onLine ? "refused" : "offline");
      // 1, 2, 4, 8, 16, 20 seconds, spread out so lanes do not retry together.
      const delay = Math.max(Math.min(20, 2 ** (attempt - 1)), Math.min(25, error.retryAfter || 0));
      await pause(delay * 1000 * (0.75 + Math.random() / 4), signal);
    }
  }
}

// YouTube's own endpoints, called as the signed-in user.
function createApi(signal, attempts = MAX_ATTEMPTS) {
  let session = null;
  let renewals = 0;

  const request = (url, build) => withRetries(async () => {
    session ||= openSession(signal);
    const current = session;
    let settings;
    try {
      settings = await current;
    } catch (error) {
      if (session === current) session = null;
      throw error;
    }
    const { headers, ...options } = await build(settings);
    const response = await fetch(url, {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      headers: {
        "x-goog-authuser": settings.account,
        ...(settings.channel ? { "x-goog-pageid": settings.channel } : {}),
        ...headers
      },
      ...options
    });
    if (response.ok) return response;
    if (response.status === 401 || response.status === 403) {
      // The session was renewed by the browser. Read it again, but not forever.
      if (session === current) {
        if ((renewals += 1) > 2) throw new ScanError("signedOut");
        session = null;
      }
    }
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      badMask: response.status === 400 && Boolean(headers?.["x-goog-fieldmask"]),
      retryAfter: Number(response.headers.get("retry-after"))
    });
  }, signal, attempts);

  return {
    async call(endpoint, body, fieldMask) {
      const response = await request(`${YOUTUBE}/youtubei/v1/${endpoint}?prettyPrint=false`, async ({ client }) => ({
        headers: {
          "content-type": "application/json",
          authorization: await sign(),
          "x-origin": YOUTUBE,
          ...(fieldMask ? { "x-goog-fieldmask": fieldMask } : {})
        },
        body: JSON.stringify({ context: { client }, ...body })
      }));
      return response.json();
    },
    // Sends a viewing report to an address that YouTube issued for the video.
    report(address, values) {
      const url = new URL(address);
      url.host = "www.youtube.com";
      for (const [name, value] of Object.entries(values)) url.searchParams.set(name, value);
      return request(url, () => ({}));
    }
  };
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
  const read = new Set();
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
        takePage(videos, page, startedAt);
        for (const video of page.videos) {
          read.add(video.id);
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
  for (const [id, { state }] of Object.entries(await jobs)) if (state !== "failed") finish(id);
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
  const read = [];
  await readHistory({
    request: (...query) => api.call("browse", ...query),
    // An entry keeps the time at which watching began, so look half a day further back.
    since: last ? Math.floor(last / 1000) - 43200 : Infinity,
    onPage: (page) => {
      takePage(videos, page, startedAt);
      read.push(...page.videos);
    }
  });
  await save({ newsRead: startedAt });
  return read;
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
  if (job) all[id] = { ...job, title: (await library).get(id)?.title ?? all[id]?.title ?? "" };
  else delete all[id];
  await chrome.storage.session.set({ finishing: all });
}

// Only the History itself decides whether a video counts as watched.
async function hasFullBar(id, signal) {
  try {
    const full = (await readNews(signal, 2)).find((video) => video.id === id)?.progress === 100;
    if (full) watched.set(id, Date.now());
    return full;
  } catch {
    signal.throwIfAborted();
    return false; // The next look may succeed.
  }
}

// Reports one viewing from the first second to the last, the way YouTube's player
// does, and returns whether the History then shows a full bar. Every call is one more
// viewing in the History, and too many of the same video make YouTube cut its page short.
async function view(id, signal, again) {
  const api = createApi(signal, 5);
  const { playbackTracking: tracking, microformat } = await api.call("player", { videoId: id });
  const [playback, watchtime] = [tracking?.videostatsPlaybackUrl?.baseUrl, tracking?.videostatsWatchtimeUrl?.baseUrl];
  // YouTube signs these addresses for each video, and only for videos the account can open.
  const length = watchtime && (Number(new URL(watchtime).searchParams.get("len")) || (await library).get(id)?.duration);
  if (!playback || !length) throw new ScanError("unavailable");
  if (length > LONGEST_VIDEO) throw new ScanError("tooLong");
  // Most videos accept the whole viewing at once. For songs YouTube counts only time that has really passed.
  const inRealTime = length <= LONGEST_REAL_TIME && (again || microformat?.playerMicroformatRenderer?.category === "Music");
  if (again && !inRealTime) return false;

  const session = { ver: 2, cpn: crypto.randomUUID().replaceAll("-", "").slice(0, 16) };
  const piece = Math.ceil(Math.min(inRealTime ? 30 : LONGEST_REPORT, length / 4));
  const startedAt = Date.now();
  await api.report(playback, { ...session, cmt: 0, rt: 0 });
  for (let from = 0; from < length; from += piece) {
    const to = Math.min(length, from + piece);
    if (inRealTime) {
      await setJob(id, { state: "watching", left: length - from });
      await pause(startedAt + to * 1000 - Date.now(), signal);
    }
    await api.report(watchtime, { ...session, st: from, et: to, cmt: to, rt: to, state: to < length ? "playing" : "paused" });
    if (inRealTime && await hasFullBar(id, signal)) return true;
  }
  // Some of YouTube's servers need up to a minute until they show the new bar.
  for (const seconds of again ? [1, 2, 3, 4] : [1, 1, 1, 2, 3, 4, 8, 10, 15, 15]) {
    await pause(seconds * 1000, signal);
    if (await hasFullBar(id, signal)) return true;
  }
  return false;
}

async function finish(id) {
  if (finishing.has(id)) return;
  const controller = new AbortController();
  const { signal } = controller;
  finishing.set(id, controller);
  stayAwake();
  try {
    await setJob(id, { state: "waiting" });
    await pause(UNDO_MS, signal);
    await setJob(id, { state: "sending" });
    await allowRequests();
    // The second try is made in real time, and alone in case several at a time are too many.
    const done = await view(id, signal, false) || await navigator.locks.request("view", { signal }, () => view(id, signal, true));
    if (done) await setJob(id, { state: "done" });
    await setJob(id, done ? null : { state: "failed", reason: "notRecorded" });
  } catch (error) {
    if (!signal.aborted && !(error instanceof ScanError)) console.error(error);
    await setJob(id, signal.aborted ? null : { state: "failed", reason: error instanceof ScanError ? error.message : "refused" });
  } finally {
    finishing.delete(id);
    rest();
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
  finish: ({ id }) => { finish(id); },
  stopFinish: ({ id }) => finishing.get(id)?.abort(new Error("stopped")),
  async remove({ ids }) {
    const videos = await library;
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
    await save();
    return { ok: true, added };
  },
  async reset() {
    for (const controller of [scan?.controller, ...finishing.values()]) controller?.abort(new Error("stopped"));
    while (scan || finishing.size) await new Promise((resolve) => setTimeout(resolve, 20));
    await refreshing; // It would save its results again.
    (await library).clear();
    bars.clear();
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
