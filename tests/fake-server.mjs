// Serves the fake History over HTTP/2 as www.youtube.com and rejects any request
// that YouTube itself would reject. Needs openssl on the PATH.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeYouTube } from "./fake-youtube.mjs";

export const COOKIE = "test-only-value";

// What a tab gets that opens the History: drawn from the data in the document, then
// from one zipped request for each token, in the elements YouTube uses.
const historyTab = (json, clearQuery) => `<!doctype html><title>History</title><style>yt-thumbnail-view-model{display:block;position:relative;width:160px;height:90px;background:#999}</style>
  ${clearQuery ? `<script>history.replaceState({}, "", "/feed/history")</script>
    <form action="/feed/history"><input name="query"><button>Search</button></form>
    <script>document.querySelector("form").onsubmit = e => {
      e.preventDefault();
      document.title = "Results for " + e.target.querySelector("input").value;
    }</script>` : ""}
<body><script>var ytInitialData = ${JSON.stringify(json)};</script><script>
  let token;
  const draw = (list) => {
    token = null;
    for (const item of list) {
      token = item.continuationItemRenderer?.continuationEndpoint.continuationCommand.token ?? token;
      for (const { lockupViewModel: card } of item.itemSectionRenderer?.contents ?? []) {
        const bar = card.contentImage.thumbnailViewModel.overlays[0].thumbnailBottomOverlayViewModel.progressBar;
        document.body.insertAdjacentHTML("beforeend", "<a href='/watch?v=" + card.contentId + "'><yt-thumbnail-view-model>" +
          (bar ? "<yt-thumbnail-overlay-progress-bar-view-model></yt-thumbnail-overlay-progress-bar-view-model>" : "") + "</yt-thumbnail-view-model></a>");
      }
    }
  };
  draw(window.ytInitialData.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents);
  async function more() {
    if (!token) return false;
    const time = Math.floor(Date.now() / 1000);
    const cookie = /SAPISID=([^;]+)/.exec(document.cookie)[1];
    const hash = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(time + " " + cookie + " https://www.youtube.com"));
    const body = new Blob([JSON.stringify({ continuation: token })]).stream().pipeThrough(new CompressionStream("gzip"));
    const response = await fetch(new Request("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", { method: "POST", body: await new Response(body).arrayBuffer(),
      headers: { "content-type": "application/json", "content-encoding": "gzip", authorization: "SAPISIDHASH " + time + "_" + [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("") } }));
    draw((await response.json()).onResponseReceivedActions[0].appendContinuationItemsAction.continuationItems);
    return true;
  }
</script>`;

export async function startServer(history, { latency = 0, recordDelay = 1200, ...options } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "unfinished-cert-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  let tls;
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=www.youtube.com",
      "-keyout", key, "-out", cert], { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    tls = { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    for (const file of [key, cert]) {
      try { unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    rmdirSync(folder);
  }

  // A successful report and the new bar becoming readable are separate events.
  const snapshot = () => fakeYouTube(history.map((entry) => ({ ...entry })), options);
  const state = { youtube: snapshot(), signedIn: true, problems: [], reports: [], views: {}, records: true, posts: 0, open: 0, peak: 0, fail: null, latency, lookups: [], erased: [] };
  const sessions = new Set();
  const server = createSecureServer(tls, async (request, response) => {
    if (request.method === "GET" && request.url.startsWith("/oembed?")) {
      if (request.headers.cookie || request.headers.authorization) state.problems.push("signed-in title lookup");
      const id = new URL(new URL(request.url, "https://www.youtube.com").searchParams.get("url")).searchParams.get("v");
      state.lookups.push(id);
      const entry = history.find((item) => item.id === id);
      if (!entry) return response.writeHead(404).end();
      return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        title: entry.title, author_name: entry.channel, thumbnail_url: `https://i.ytimg.com/vi/${entry.thumbnailId || id}/hqdefault.jpg`
      }));
    }
    if (request.method === "GET" && request.headers["sec-fetch-dest"] === "document") {
      response.writeHead(200, { "content-type": "text/html" }).end(historyTab(state.youtube.browse({ browseId: "FEhistory" }), state.clearQuery));
      return;
    }
    if (request.method === "GET" && request.url === "/feed/history") {
      if (!(request.headers.cookie || "").includes(`SAPISID=${COOKIE}`)) state.problems.push("History page requested without the cookie");
      response.writeHead(200, { "content-type": "text/html" });
      response.write(`<script>ytcfg.set({"GL":"US","HL":"en","INNERTUBE_CLIENT_VERSION":"2.20261222.00.00",` +
        `"LOGGED_IN":${state.signedIn},"SESSION_INDEX":"0"});</script>`);
      setTimeout(() => response.end(`<script>var ytInitialData = ${JSON.stringify("x".repeat(3e6))}</script>`), 300);
      return;
    }
    // Viewing reports, treated the way the real ones were seen to be treated: the reply is
    // always 204, and only a complete report to the address signed for the video counts.
    // For a song, only time that has really passed counts. A stretch of several hours counts for nothing.
    if (request.url.startsWith("/api/stats/")) {
      const report = new URL(request.url, "https://www.youtube.com").searchParams;
      const entry = history.find((item) => item.id === report.get("docid"));
      const view = state.views[report.get("cpn")] ||= { id: entry.id, startedAt: Date.now(), watched: 0, starts: 0 };
      if (request.url.startsWith("/api/stats/playback")) view.starts += 1;
      const valid = request.method === "POST" && report.get("vm") === `signed-${entry.id}` && report.get("cpn").length === 16 && report.has("rt") &&
        request.headers.origin === "https://www.youtube.com" && request.headers["x-goog-authuser"] === "0" &&
        (request.headers.cookie || "").includes(`SAPISID=${COOKIE}`);
      if (!valid) state.problems.push(`viewing report ${request.method} ${request.url}`);
      if (request.url.startsWith("/api/stats/watchtime") && report.get("state")) {
        // As measured: long stretches and positions after 24 hours are ignored, and
        // the percentage follows from the length that the report itself carries.
        const stretch = report.get("et") - report.get("st");
        if (stretch <= 7200 && report.get("et") <= 86400) view.watched += stretch;
        const counted = entry.song ? Math.min(view.watched, (Date.now() - view.startedAt) / 1000) : view.watched;
        const length = entry.song ? entry.duration : Number(report.get("len"));
        if (state.records && valid && counted >= length * 0.8) {
          Object.assign(entry, { progress: 100, resumeAt: 0, at: Date.now() / 1000 });
          setTimeout(() => { state.youtube = snapshot(); }, recordDelay);
        }
      }
      state.reports.push(entry.id);
      if (state.dropEnd && report.get("state") === "paused" && Number(report.get("st")) < entry.duration) {
        return request.stream.close(2);
      }
      return response.writeHead(204).end();
    }
    if (request.method !== "POST" || !/^\/youtubei\/v1\/(browse|player|feedback)\?/.test(request.url)) {
      response.writeHead(404).end();
      return;
    }
    state.posts += 1;
    state.peak = Math.max(state.peak, ++state.open);
    let body;
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      body = Buffer.concat(chunks);
      body = (request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString();
    } catch {
      state.open -= 1; // The browser cancelled the request.
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, state.latency));
    state.open -= 1;
    const [, time, hash] = /^SAPISIDHASH (\d+)_([0-9a-f]{40})$/.exec(request.headers.authorization || "") || [];
    const expected = createHash("sha1").update(`${time} ${COOKIE} https://www.youtube.com`).digest("hex");
    if (request.headers.origin !== "https://www.youtube.com") state.problems.push(`Origin ${request.headers.origin}`);
    if (hash !== expected) state.problems.push("wrong signature");
    if (!(request.headers.cookie || "").includes(`SAPISID=${COOKIE}`)) state.problems.push("request without the cookie");
    const status = state.fail?.(state.posts, request.url);
    if (status === "drop") return request.stream.close(2);
    if (status) return response.writeHead(status, { "content-type": "application/json" }).end("{}");
    response.writeHead(200, { "content-type": "application/json" });
    if (request.url.startsWith("/youtubei/v1/feedback")) {
      const { feedbackTokens } = JSON.parse(body);
      state.erased.push(...feedbackTokens);
      if (!state.ignoreFeedback) {
        for (let index = history.length - 1; index >= 0; index -= 1) {
          if (feedbackTokens.includes(`erase-${history[index].id}`)) history.splice(index, 1);
        }
        setTimeout(() => { state.youtube = snapshot(); }, recordDelay);
      }
      return response.end(JSON.stringify({ feedbackResponses: [{ isProcessed: true }] }));
    }
    if (request.url.startsWith("/youtubei/v1/player")) {
      const entry = history.find((item) => item.id === JSON.parse(body).videoId);
      if (!entry) return response.end(JSON.stringify({ playabilityStatus: { status: "ERROR" } }));
      const address = (kind) => ({ baseUrl: `https://s.youtube.com/api/stats/${kind}?docid=${entry.trackingId ?? entry.id}&len=${entry.trackingLength ?? entry.duration}&vm=signed-${entry.id}` });
      return response.end(JSON.stringify(entry.membersOnly && !entry.playable ? { playabilityStatus: { status: "UNPLAYABLE" } }
        : { videoDetails: { videoId: entry.id, lengthSeconds: String(entry.duration - 1) },
          microformat: { playerMicroformatRenderer: { category: entry.category ?? (entry.song ? "Music" : "Education") } },
          playbackTracking: { videostatsPlaybackUrl: address("playback"), videostatsWatchtimeUrl: address("watchtime") } }));
    }
    response.end(JSON.stringify(state.youtube.browse(JSON.parse(body), request.headers["x-goog-fieldmask"] || null)));
  });
  server.on("session", (session) => {
    sessions.add(session);
    session.on("error", () => {}).on("close", () => sessions.delete(session));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, { port: server.address().port, close: () => { sessions.forEach((session) => session.destroy()); server.close(); } });
}
