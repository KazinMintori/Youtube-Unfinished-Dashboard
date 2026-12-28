import { FIELD_MASK, parsePage, readHistory } from "./history.js";
import { historyQuery } from "./library.js";

const YOUTUBE = "https://www.youtube.com";
const MAX_ATTEMPTS = 7;
const REQUEST_TIMEOUT_MS = 25000;
const LONGEST_REPORT = 3600;
const LONGEST_VIDEO = 86400; // YouTube ignores every position after 24 hours.
const LONGEST_REAL_TIME = 1800; // Only short songs may need a later position update.
const CHECK_AT_MS = [350, 1500, 3000, 4000, 5500, 8000, 13000, 21000, 34000, 47000, 60000];

// ---------------------------------------------------------------------------
// Talking to YouTube
// ---------------------------------------------------------------------------

export class ScanError extends Error {}

// YouTube refuses API calls whose Origin is an extension.
export async function allowRequests() {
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

export function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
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
export function createApi(signal, attempts = MAX_ATTEMPTS) {
  let session = null;
  let renewals = 0;

  const request = (url, build, tries = attempts) => withRetries(async () => {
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
  }, signal, tries);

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
      // A lost response does not mean YouTube missed the start of this viewing.
      return request(url, ({ client }) => {
        url.searchParams.set("c", client.clientName);
        url.searchParams.set("cver", client.clientVersion);
        return { redirect: "error" };
      }, 1);
    }
  };
}

// Check the newest occurrence in YouTube's response, before any local merging.
// A report normally moves the video onto the first page.
async function hasFullBar(entry, api, search = false) {
  let first;
  const check = (query) => readHistory({
    request: (body, mask) => api.call("browse", query ? { ...body, query } : body, mask),
    since: Infinity,
    onPage: (page) => { first = page.videos.find((video) => video.id === entry.id); }
  });
  await check();
  if (!first && search) {
    const query = historyQuery(entry.title);
    if (query && query !== entry.id) await check(query);
  }
  return first?.progress === 100;
}

// The command behind "Remove from watch history" in a video's menu.
function removalToken(node, id) {
  if (!node || typeof node !== "object") return null;
  const { feedbackToken, contentId, actions } = node.feedbackEndpoint ?? {};
  if (feedbackToken && contentId === id &&
      actions?.some((action) => action.hideItemSectionVideosByIdCommand?.videoId === id)) return feedbackToken;
  for (const child of Object.values(node)) {
    const token = removalToken(child, id);
    if (token) return token;
  }
  return null;
}

// YouTube offers this even for a video that the account can no longer open. It
// removes every viewing of the video. True once the video has left the History.
export async function eraseViews({ id, watchedAt }, signal) {
  const api = createApi(signal, 3);
  const found = new AbortController();
  const search = createApi(AbortSignal.any([signal, found.signal]), 3);
  const lists = (json) => parsePage(json).videos.some((video) => video.id === id);
  // The saved time is an estimate within one page, and a page rarely covers a week.
  const body = await new Promise((resolve, reject) => {
    readHistory({
      request: async (query, mask) => {
        const json = await search.call("browse", query, mask);
        if (lists(json)) resolve(query);
        return json;
      },
      onPage() {},
      ...(watchedAt ? { since: Math.floor(watchedAt) - 7 * 86400 } : {})
    }).then(() => resolve(null), reject);
  });
  found.abort(new Error("found"));
  if (!body) throw new ScanError("unavailable");
  const token = removalToken(await api.call("browse", body), id);
  if (!token) throw new ScanError("unreadable");
  await api.call("feedback", { feedbackTokens: [token], isFeedbackTokenUnencrypted: false, shouldMerge: false });
  for (const wait of [500, 1500, 3000, 6000, 10000]) {
    await pause(wait, signal);
    const page = await api.call("browse", body, FIELD_MASK);
    if (parsePage(page).signedOut) throw new ScanError("signedOut");
    if (!lists(page)) return true;
  }
  return false;
}

export function strategyFor(length, category) {
  if (!Number.isFinite(length) || length <= 0) throw new ScanError("unavailable");
  if (length > LONGEST_VIDEO) return "extended";
  if (category === "Music" && length <= LONGEST_REAL_TIME) return "music";
  return length > 4 * LONGEST_REPORT ? "hourly" : "quick";
}

export async function trackingFor(entry, api) {
  const { id, duration } = entry;
  const { playbackTracking, playabilityStatus, microformat, videoDetails, streamingData } = await api.call("player", { videoId: id });
  if (playabilityStatus?.status && playabilityStatus.status !== "OK") throw new ScanError("unavailable");
  if (videoDetails?.videoId && videoDetails.videoId !== id) throw new ScanError("unreadable");
  if (videoDetails?.isLive || videoDetails?.isUpcoming) throw new ScanError("unavailable");
  const address = (name, kind) => {
    const value = playbackTracking?.[name]?.baseUrl;
    if (!value) throw new ScanError("unavailable");
    const url = new URL(value);
    if (!["https://www.youtube.com", "https://s.youtube.com"].includes(url.origin) ||
        url.pathname !== `/api/stats/${kind}` || url.searchParams.get("docid") !== id) throw new ScanError("unreadable");
    return url;
  };
  const playback = address("videostatsPlaybackUrl", "playback");
  const watchtime = address("videostatsWatchtimeUrl", "watchtime");
  const reported = Number(watchtime.searchParams.get("len"));
  const details = Number(videoDetails?.lengthSeconds);
  const other = Number(playback.searchParams.get("len"));
  const length = reported || details || duration;
  if (!(length > 0) || !Number.isFinite(length)) throw new ScanError("unavailable");
  const strategy = strategyFor(Math.max(length, duration || 0, details || 0, other || 0),
    microformat?.playerMicroformatRenderer?.category);
  // YouTube works out the percentage from the length in the report, which its own
  // player supplies too. Reporting one hour as the full length fills the bar of a
  // video whose real end lies beyond the last position that YouTube accepts.
  if (strategy === "extended") {
    for (const url of [playback, watchtime]) url.searchParams.set("len", LONGEST_REPORT);
    return { playback, watchtime, length: LONGEST_REPORT, strategy, endPosition: LONGEST_REPORT };
  }
  // A rounded-up thumbnail timestamp can lie beyond the final media sample.
  // Derive a position within all available streams without changing signed URLs.
  const bounds = (streamingData?.adaptiveFormats ?? []).map(item => Number(item.approxDurationMs) / 1000)
    .filter(seconds => seconds > 0 && Math.abs(length - seconds) < 1);
  const endPosition = Math.min(length, ...bounds);
  return { playback, watchtime, length, strategy, endPosition };
}

// One playback per click. After a restart only verify or finish the existing
// session. Signed URLs stay in memory and are never copied to storage.
export async function view(entry, signal, { previous, ready, setJob, api = createApi(signal, 2) }) {
  const { id } = entry;
  // Read History during Undo. No playback or position changes until it expires.
  const complete = await hasFullBar(entry, api, true);
  if (ready) await ready();
  signal.throwIfAborted();
  if (complete) return true;
  let job = previous;
  let tracking;
  const fresh = !job || job.state === "waiting" || job.state === "preparing";
  if (fresh) {
    tracking = await trackingFor(entry, api);
    const { playback, length, strategy } = tracking;
    const cpn = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    job = { state: "sending", cpn, length, strategy, music: strategy === "music", startedAt: Date.now(), next: 0 };
    await setJob(id, job);
    await api.report(playback, { ver: 2, cpn, cmt: 0, rt: 0 });
  }
  if (!job.cpn || !job.startedAt) return false; // A job from an older version can only be checked.
  const { cpn, length, music, startedAt } = job;
  if (job.state === "sending") {
    tracking ||= await trackingFor(entry, api);
    if (tracking.length !== length) throw new ScanError("unreadable");
    const piece = job.strategy === "hourly" ? LONGEST_REPORT : Math.ceil(length / 4);
    for (let from = job.next; from < length; from += piece) {
      const to = Math.min(length, from + piece);
      // If the worker disappears after sending, don't report the same stretch twice.
      job.next = to;
      await setJob(id, job);
      try {
        await api.report(tracking.watchtime, { ver: 2, cpn, st: from, et: to, cmt: to, rt: to, state: to < length ? "playing" : "paused" });
      } catch (error) {
        signal.throwIfAborted();
        if (error.message === "signedOut") throw error;
        job.interrupted = true;
        break;
      }
    }
    job = { ...job, state: "checking", sentAt: Date.now() };
    await setJob(id, job);
  }

  // A delayed History reply is not a reason to play an entire video again.
  // Repeat only the final position, without adding any seconds watched.
  const { sentAt } = job;
  const checkpoints = [1500];
  if (music) {
    for (const fraction of [0.85, 0.92, 1]) {
      const at = Math.ceil(length * 1000 * fraction) + startedAt - sentAt;
      if (at > checkpoints.at(-1) + 500) checkpoints.push(at);
    }
  }
  const checks = new Set(CHECK_AT_MS);
  for (const at of checkpoints) {
    checks.add(at);
    checks.add(at + 1500);
  }
  const resumedAt = fresh ? 0 : Date.now();
  let error;
  const schedule = [...checks].sort((a, b) => a - b);
  for (const at of schedule) {
    // Don't run a backlog of missed polls after sleep or a network timeout.
    if (sentAt + at <= resumedAt) continue;
    if (sentAt + at < Date.now() - 1500 && at !== schedule.at(-1)) continue;
    await pause(sentAt + at - Date.now(), signal);
    try {
      if (await hasFullBar(entry, api, at === schedule.at(-1))) return true;
      error = null;
      if (checkpoints.includes(at)) {
        tracking ||= await trackingFor(entry, api);
        if (tracking.length !== length) throw new ScanError("unreadable");
        const end = tracking.endPosition;
        await api.report(tracking.watchtime, { ver: 2, cpn, st: end, et: end, cmt: end, rt: length, state: "paused", final: 1 });
      }
      if (music && at >= 4000 && job.state !== "watching" && Date.now() < startedAt + length * 1000) {
        job = { ...job, state: "watching", until: startedAt + length * 1000 };
        await setJob(id, job);
      }
    } catch (failure) {
      signal.throwIfAborted();
      // Each read already retries. Two consecutive failures must not start a long music wait.
      if (error || ["signedOut", "unavailable", "unreadable", "offline"].includes(failure.message)) throw failure;
      error = failure;
    }
  }
  if (error) throw error;
  if (job.interrupted) throw new ScanError("refused");
  return false;
}
