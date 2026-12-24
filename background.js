import { readHistory } from "./history.js";
import { applyPage, fromArray, importBackup, putBack, remove, toArray } from "./library.js";

const YOUTUBE = "https://www.youtube.com";
const UNDO_MS = 5000;
const SAVE_INTERVAL_MS = 1500;
const STATUS_INTERVAL_MS = 200;
const MAX_ATTEMPTS = 7;
const REQUEST_TIMEOUT_MS = 25000;

let scan = null; // The running scan: { startedAt, controller }.
let refreshing = null;
let refreshedAt = 0;
const finishing = new Map(); // id -> AbortController, while Undo is offered.
const library = chrome.storage.local.get("videos").then(({ videos }) => fromArray(videos));

async function save(extra = {}) {
  await chrome.storage.local.set({ videos: toArray(await library), ...extra });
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

// Returns a function that calls one of YouTube's own endpoints as the signed-in user.
function createApi(signal, attempts = MAX_ATTEMPTS) {
  let session = null;
  let renewals = 0;
  return (endpoint, body, fieldMask) => withRetries(async () => {
    session ||= openSession(signal);
    const current = session;
    let settings;
    try {
      settings = await current;
    } catch (error) {
      if (session === current) session = null;
      throw error;
    }
    const response = await fetch(`${YOUTUBE}/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      headers: {
        "content-type": "application/json",
        authorization: await sign(),
        "x-origin": YOUTUBE,
        "x-goog-authuser": settings.account,
        ...(settings.channel ? { "x-goog-pageid": settings.channel } : {}),
        ...(fieldMask ? { "x-goog-fieldmask": fieldMask } : {})
      },
      body: JSON.stringify({ context: { client: settings.client }, ...body })
    });
    if (response.ok) return response.json();
    if (response.status === 401 || response.status === 403) {
      // The session was renewed by the browser. Read it again, but not forever.
      if (session === current) {
        if ((renewals += 1) > 2) throw new ScanError("signedOut");
        session = null;
      }
    }
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      badMask: response.status === 400 && Boolean(fieldMask),
      retryAfter: Number(response.headers.get("retry-after"))
    });
  }, signal, attempts);
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

async function runScan() {
  const startedAt = Date.now();
  const controller = new AbortController();
  const { signal } = controller;
  scan = { startedAt, controller };
  const videos = await library;
  const read = new Set();
  let withProgress = false;
  let lastSave = startedAt;
  let lastStatus = 0;
  let writes = Promise.resolve();

  const found = () => videos.values().reduce((total, entry) => total + (entry.seen === startedAt && entry.removedAt === undefined ? 1 : 0), 0);
  const report = () => chrome.storage.session.set({ scan: { running: true, startedAt, read: read.size, found: found() } });
  // The browser suspends an idle worker after 30 seconds. The alarm restarts the
  // scan if the worker is ended anyway, whether or not the dashboard is open.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  chrome.alarms.create("scan", { periodInMinutes: 0.5 });
  chrome.action.setBadgeBackgroundColor({ color: "#5f6368" });
  chrome.action.setBadgeText({ text: "…" });

  let outcome;
  try {
    await report();
    await allowRequests();
    const api = createApi(signal);
    const { complete } = await readHistory({
      request: (...query) => api("browse", ...query),
      onPage: (page) => {
        if (signal.aborted) return;
        applyPage(videos, page, startedAt);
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
  } catch (error) {
    outcome = signal.aborted ? "stopped" : error instanceof ScanError ? error.message
      : error.message === "signedOut" ? "signedOut" : "unreadable";
    if (outcome === "unreadable") console.error(error);
  }
  controller.abort(); // Ends requests other lanes still have open.
  clearInterval(keepAlive);
  await writes.catch(() => {});
  const lastScan = { outcome, finishedAt: Date.now(), seconds: (Date.now() - startedAt) / 1000, read: read.size };
  // Only a complete scan proves that a saved video has left the History.
  await save({ lastScan, ...(outcome === "complete" ? { completeScan: startedAt } : {}) });
  await chrome.storage.session.set({ scan: { running: false } });
  chrome.alarms.clear("scan");
  chrome.action.setBadgeText({ text: "" });
  scan = null;
}

function startScan() {
  if (scan) return;
  runScan().catch(async (error) => {
    console.error(error);
    scan = null;
    chrome.alarms.clear("scan");
    chrome.action.setBadgeText({ text: "" });
    await chrome.storage.session.set({ scan: { running: false } });
  });
}

// Called by the alarm and by a dashboard that opens during a scan. If the browser
// ended this worker in the meantime, the scan begins again; its results are saved.
async function resumeScan() {
  const { scan: status } = await chrome.storage.session.get("scan");
  if (status?.running) startScan();
}
chrome.alarms.onAlarm.addListener(resumeScan);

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
    request: (...query) => api("browse", ...query),
    // An entry keeps the time at which watching began, so look half a day further back.
    since: last ? Math.floor(last / 1000) - 43200 : Infinity,
    onPage: (page) => {
      applyPage(videos, page, startedAt);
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

// Reports the video as watched to the end, the way YouTube's own player does, and
// succeeds only once the History itself shows a full bar.
async function finish(id) {
  const controller = new AbortController();
  const { signal } = controller;
  finishing.set(id, controller);
  try {
    await allowRequests();
    const api = createApi(signal, 3);
    // YouTube signs these addresses for each video, and only for videos the account can open.
    const getAddresses = async () => {
      const { playbackTracking: tracking } = await api("player", { videoId: id });
      return [tracking?.videostatsPlaybackUrl?.baseUrl, tracking?.videostatsWatchtimeUrl?.baseUrl];
    };
    let addresses = await getAddresses();
    if (!addresses.every(Boolean)) return { ok: false, reason: "unavailable" };
    await pause(UNDO_MS, signal);
    finishing.delete(id);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) addresses = await getAddresses();
      const playback = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
      for (const [index, address] of addresses.entries()) {
        const url = new URL(address);
        url.host = "www.youtube.com";
        const length = Number(url.searchParams.get("len")) || (await library).get(id)?.duration || 0;
        const end = Math.max(1, length - 1);
        const report = { ver: 2, cpn: playback, el: "detailpage", cmt: end, ...(index ? { st: 0, et: end } : {}) };
        for (const [name, value] of Object.entries(report)) url.searchParams.set(name, value);
        await fetch(url, { credentials: "include", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      }
      for (let look = 0; look < 4; look += 1) {
        await pause(1000, signal);
        const read = await readNews(signal, 2);
        if (read.find((video) => video.id === id)?.progress === 100) return { ok: true };
      }
    }
    return { ok: false };
  } catch (error) {
    if (signal.aborted) return { ok: false, reason: "undone" };
    throw error;
  } finally {
    finishing.delete(id);
  }
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const actions = {
  scan: () => startScan(),
  stop: () => scan?.controller.abort(new Error("stopped")),
  resume: resumeScan,
  refresh,
  finish: ({ id }) => finish(id),
  undoFinish: ({ id }) => finishing.get(id)?.abort(new Error("undone")),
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
    await save();
    return { ok: true, added };
  },
  async reset() {
    scan?.controller.abort(new Error("stopped"));
    while (scan) await new Promise((resolve) => setTimeout(resolve, 20));
    (await library).clear();
    await chrome.storage.local.clear();
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = Object.hasOwn(actions, message?.type) && actions[message.type];
  if (!action || sender.id !== chrome.runtime.id) return;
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
