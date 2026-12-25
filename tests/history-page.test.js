import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import { parsePage } from "../history.js";
import { fakeYouTube } from "./fake-youtube.mjs";

const source = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const videoId = (number) => `v${String(number).padStart(10, "0")}`;
const browse = (body) => new Request("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", {
  method: "POST", headers: { "content-type": "application/json", "content-encoding": "gzip" }, body: gzipSync(JSON.stringify(body)) });

// Follows the History the way YouTube's page does, and returns the videos in the order shown.
async function scrollThrough(history, { extended, direct, pageSize }) {
  const youtube = fakeYouTube(history, { pageSize });
  const window = { async fetch(input, init) {
    const body = init ? JSON.parse(init.body) : JSON.parse(await new Response(input.body.pipeThrough(new DecompressionStream("gzip"))).text());
    return Response.json(youtube.browse(body));
  } };
  const context = vm.createContext({ window, location: { pathname: direct ? "/feed/history" : "/", search: "" }, console,
    Request, Response, Headers, DecompressionStream, atob, btoa, structuredClone });
  if (extended) for (const name of ["cursor.js", "history-page.js"]) vm.runInContext(source(name), context);
  const shown = [];
  let most = 0; // Requests for one load.
  let page;
  if (direct) {
    window.ytInitialData = youtube.browse({ browseId: "FEhistory" });
    page = parsePage(window.ytInitialData);
  } else page = parsePage(await (await window.fetch(browse({ browseId: "FEhistory" }))).json());
  for (;;) {
    shown.push(...page.videos.map((video) => video.id));
    if (!page.token) return { shown, most };
    const before = youtube.requests;
    page = parsePage(await (await window.fetch(browse({ continuation: page.token }))).json());
    most = Math.max(most, youtube.requests - before);
  }
}

test("YouTube's History page goes on past repeated viewings, in order and without doubles", async () => {
  let cut = 0;
  for (let seed = 1; seed <= 30; seed += 1) {
    let state = seed * 7919;
    const next = () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const history = [];
    const pageSize = 40 + Math.floor(next() * 160);
    let at = Date.now() / 1000 - next() * 3600;
    for (let index = 0; index < 1500; index += 1) {
      history.push({ at, id: videoId(index), progress: 50 });
      // On some days the video before is played over and over.
      if (Math.floor(at / 86400) % 9 === seed % 9) for (let again = next() * 3 - 1; again > 0; again -= 1) history.push({ at: at - again, id: videoId(index), progress: 50 });
      at -= 3 + (next() < 0.99 ? next() * 1500 : next() * 40 * 86400);
    }
    const options = { pageSize, direct: seed % 2 === 0 };
    const plain = await scrollThrough(history, options);
    const { shown, most } = await scrollThrough(history, { ...options, extended: true });
    if (new Set(plain.shown).size < 1500) cut += 1;
    else assert.deepEqual(shown, plain.shown, `seed ${seed}: a complete History must stay as it is`);
    assert.equal(new Set(shown).size, 1500, `seed ${seed}`);
    assert.deepEqual([...new Set(shown)], Array.from({ length: 1500 }, (_, index) => videoId(index)), `seed ${seed}: order`);
    // Without the extension, YouTube shows a video twice when its viewings fall on two pages or two days.
    assert.ok(shown.length < 1500 + 40, `seed ${seed}: ${shown.length - 1500} doubles`);
    assert.ok(most <= 25, `seed ${seed}: ${most} requests for one load`);
  }
  assert.ok(cut > 10, `only ${cut} of the simulated histories were cut`);
});

test("a loader that asks twice for the same place gets the videos only once", async () => {
  const now = Date.now() / 1000;
  const history = Array.from({ length: 600 }, (_, index) => ({ at: now - index * 200, id: index < 200 && index % 2 ? "repeated___" : videoId(index), progress: 50 }));
  const youtube = fakeYouTube(history);
  let broken = false;
  const window = { async fetch(input, init) {
    if (broken) return new Response("", { status: 503 });
    return Response.json(youtube.browse(init ? JSON.parse(init.body) : { browseId: "FEhistory" }));
  } };
  const context = vm.createContext({ window, location: { pathname: "/", search: "" }, console: { warn() {} }, Request, Response, Headers, DecompressionStream, atob, btoa, structuredClone });
  for (const name of ["cursor.js", "history-page.js"]) vm.runInContext(source(name), context);
  const load = async (body, signal) => parsePage(await (await window.fetch(new Request(browse(body), { signal }))).json());
  const { token } = await load({ browseId: "FEhistory" });
  assert.match(token, /^unfinished-dashboard-/);

  broken = true;
  assert.equal((await window.fetch(browse({ continuation: token }))).status, 503);
  broken = false;
  const gone = new AbortController();
  const dropped = load({ continuation: token }, gone.signal).catch(() => null);
  gone.abort(); // Nobody reads this answer, so the next request gets it in full.
  const both = Promise.all([load({ continuation: token }), load({ continuation: token })]);
  // Requests sent together can be handled in either order.
  const [first, second] = (await both).sort((a, b) => b.videos.length - a.videos.length);
  await dropped;
  assert.ok(first.videos.length > 20);
  assert.equal(second.videos.length, 0);
  assert.equal(second.token, first.token);
});

test("requests that do not concern the History are left alone", async () => {
  const sent = [];
  const window = { fetch: async (input) => { sent.push(input); return "untouched"; } };
  const context = vm.createContext({ window, location: { pathname: "/", search: "" }, console, Request, Response, Headers, DecompressionStream, atob, btoa, structuredClone });
  for (const name of ["cursor.js", "history-page.js"]) vm.runInContext(source(name), context);
  const requests = [browse({ browseId: "FEwhat_to_watch" }), browse({ browseId: "FEhistory", query: "moon" }), browse({ continuation: "other" }), "https://www.youtube.com/x"];
  for (const request of requests) assert.equal(await window.fetch(request), "untouched");
  assert.deepEqual(sent, requests);
  assert.equal(sent[0].bodyUsed, false);
});
