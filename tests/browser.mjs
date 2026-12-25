// Runs the real extension in a real browser against the fake server.
//   npm install --no-save puppeteer && node tests/browser.mjs [path to Chrome or Edge] [part of a check's name]
// Set EXTENSION to a folder to check an unpacked release instead of the source.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COOKIE, startServer } from "./fake-server.mjs";

const { default: puppeteer } = await import(process.env.PUPPETEER || "puppeteer");
const NOW = Date.now() / 1000;
const videoId = (number) => `v${String(number).padStart(10, "0")}`;

export async function launch(server, options = {}) {
  const browser = await puppeteer.launch({
    executablePath: process.argv[2] || undefined,
    pipe: true,
    enableExtensions: [resolve(process.env.EXTENSION || join(import.meta.dirname, ".."))],
    userDataDir: mkdtempSync(join(tmpdir(), "unfinished-browser-")),
    args: [`--host-resolver-rules=MAP www.youtube.com 127.0.0.1:${server.port}`, "--ignore-certificate-errors"],
    ...options
  });
  await browser.setCookie({ name: "SAPISID", value: COOKIE, domain: ".youtube.com", path: "/", secure: true, sameSite: "Lax" });
  const target = await browser.waitForTarget((item) => item.url().endsWith("/dashboard.html"));
  const page = await target.page();
  await page.bringToFront(); // The browser's own first tab can take the focus, and hidden pages do not draw.
  page.setDefaultTimeout(20000);
  await page.waitForFunction(() => document.querySelector("#scan").textContent);
  return { browser, page };
}

const text = (page, selector) => page.$eval(selector, (node) => node.textContent);
const stored = (page) => page.evaluate(() => chrome.storage.local.get());
const finished = (page, timeout = 20000) => page.waitForFunction(async () => !(await chrome.storage.session.get("scan")).scan?.running &&
  document.querySelector("#outcome").textContent, { timeout });
async function scan(page, timeout) {
  const before = (await stored(page)).lastScan?.finishedAt ?? 0;
  await page.click("#scan");
  // A refused scan can be over before the page is looked at, so wait for its result.
  await page.waitForFunction(async (last) => (await chrome.storage.local.get("lastScan")).lastScan?.finishedAt > last, { timeout }, before);
  await finished(page, timeout);
}
const message = (page, part, timeout = 20000) => page.waitForFunction((wanted) =>
  !document.querySelector("#toast").hidden && document.querySelector("#toast span").textContent.includes(wanted), { timeout }, part);
async function endWorker(browser) {
  const worker = await browser.waitForTarget((item) => item.type() === "service_worker");
  await (await worker.worker()).close();
}

// 5,000 watched videos over two years: 1 in 50 unfinished.
const makeHistory = () => Array.from({ length: 5000 }, (_, index) => ({
  at: NOW - 3600 - index * 12600, id: videoId(index), title: `Video ${index}`, duration: 1000,
  ...(index % 50 === 7 ? { progress: 40, resumeAt: 400 + index % 100 } : { progress: 100 })
}));

// Today one video was played again after every other. YouTube then ends the first page as if nothing followed.
function makeCutHistory() {
  const today = Array.from({ length: 150 }, (_, index) => ({ at: NOW - 60 - index * 0.3, id: index % 2 ? "repeated___" : `t${videoId(index).slice(1)}`, progress: 100 }));
  return { today, history: [...today, ...makeHistory().map((entry) => ({ ...entry, at: entry.at - 86400 }))] };
}

const checks = {
  async "YouTube's own pages show the whole History, and bars that YouTube has forgotten"() {
    const { history } = makeCutHistory();
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      const { bars } = await stored(page);
      assert.equal(Object.keys(bars).length, 5076);
      assert.deepEqual([bars[videoId(6)], bars[videoId(7)]], [100, 40.7]);

      // A year later: YouTube has forgotten every position, and two videos were never seen with one.
      for (const entry of history) Object.assign(entry, { progress: null, resumeAt: 0 });
      history.push({ at: NOW - 200, id: "newvideo___", progress: null }, { at: NOW - 201, id: "withbar____", progress: 30 });
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      const tab = await browser.newPage();
      await tab.goto("https://www.youtube.com/feed/history");
      assert.ok(await tab.$$eval("a", (links) => links.length) < 100, "the first page must be cut short");
      for (let load = 0; load < 6; load += 1) assert.equal(await tab.evaluate("more()"), true, `load ${load}`);
      const ids = await tab.$$eval("a", (links) => links.map((link) => link.href.slice(-11)));
      const wanted = [...new Set([...history].sort((a, b) => b.at - a.at).map((entry) => entry.id))];
      assert.deepEqual([...new Set(ids)], wanted.slice(0, new Set(ids).size));
      assert.ok(ids.length > 500, `${ids.length} videos after six loads`);

      const barOf = (id) => tab.$eval(`a[href$="${id}"] yt-thumbnail-view-model`, (picture) => {
        const style = getComputedStyle(picture, "::after");
        return [picture.dataset.unfinishedBar ?? null, style.content === "none" ? null : `${style.height} ${style.width} ${style.backgroundSize}`];
      });
      await tab.waitForFunction((id) => document.querySelector(`a[href$="${id}"] [data-unfinished-bar]`), {}, videoId(7));
      assert.deepEqual(await barOf(videoId(6)), ["100", "4px 160px 100% 100%"]);
      assert.deepEqual(await barOf(videoId(7)), ["40.7", "4px 160px 40.7% 100%"]);
      assert.deepEqual(await barOf("withbar____"), [null, null], "YouTube's own bar stays");
      assert.deepEqual(await barOf("newvideo___"), [null, null], "not known before the next scan");
      await page.bringToFront(); // A covered page cannot be clicked.
      await scan(page);
      await tab.bringToFront();
      await tab.reload();
      for (let load = 0; load < 9 && !await tab.$('a[href$="newvideo___"]'); load += 1) await tab.evaluate("more()");
      await tab.waitForFunction(() => document.querySelector('a[href$="newvideo___"] [data-unfinished-bar="forgotten"]'));

      // An element that YouTube uses again for another video follows it.
      await tab.$eval(`a[href$="newvideo___"]`, (link) => { link.href = "/watch?v=neverwatch1"; });
      await tab.waitForFunction(() => !document.querySelector('a[href$="neverwatch1"] [data-unfinished-bar]'));

      // The page's own scripts reach nothing of the extension, and its content scripts may only read.
      assert.equal(await tab.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage), "undefined");

      // The backup carries all bars into another browser.
      const backup = { format: "youtube-unfinished-dashboard", version: 2, videos: [], bars: (await stored(page)).bars };
      await page.evaluate(() => chrome.runtime.sendMessage({ type: "reset" }));
      assert.deepEqual(await stored(page), {});
      await page.evaluate((file) => chrome.runtime.sendMessage({ type: "import", backup: file }), backup);
      assert.deepEqual((await stored(page)).bars, backup.bars);
      await page.bringToFront();
      await page.click("#settings");
      await page.waitForFunction(() => document.querySelector("#bars").textContent.includes("5,078 watched videos"));
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "one click lists every unfinished video"() {
    const history = makeHistory();
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await scan(page);
      const data = await stored(page);
      assert.equal(data.lastScan.outcome, "complete");
      assert.equal(data.lastScan.read, 5000);
      assert.equal(data.videos.length, 100);
      assert.deepEqual(data.videos.map((video) => video.id), history.filter((entry) => entry.progress < 100).map((entry) => entry.id));
      assert.deepEqual(server.problems, []);
      assert.ok(server.peak > 6, `only ${server.peak} requests at once`);
      assert.equal((await browser.pages()).filter((tab) => tab.url().includes("youtube.com")).length, 0);

      // The list loads further rows as it is scrolled.
      assert.equal(await page.$$eval(".card", (cards) => cards.length), 60);
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 100);
      await page.evaluate(() => new Promise((drawn) => { scrollTo(0, 0); requestAnimationFrame(() => requestAnimationFrame(drawn)); }));
      assert.match(await page.$eval(".card .title", (link) => link.href), /watch\?v=v0000000007&t=407s$/);

      // Remove, undo, remove again: the choice survives the next scan until the video is watched further.
      await page.click(".card .remove");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 99);
      await page.click("#undo");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 100);
      await page.click(".card .remove");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 99);
      await scan(page);
      assert.equal((await stored(page)).videos[0].removedAt, 407);
      history[7].resumeAt = 500;
      history[57].progress = 100;
      history.splice(107, 1);
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      await scan(page);
      const after = await stored(page);
      assert.equal(after.videos[0].removedAt, undefined);
      assert.equal(after.videos.some((video) => video.id === videoId(57)), false);
      await page.click('[data-group="missing"]');
      assert.equal(await text(page, ".card .title"), "Video 107");

      await page.click('[data-group="all"]');
      await page.type("#search", "video 1207");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a History page that ends early never empties the list"() {
    const { today, history } = makeCutHistory();
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      assert.equal((await stored(page)).lastScan.outcome, "complete");
      assert.equal((await stored(page)).lastScan.read, 5076);
      const complete = (await stored(page)).completeScan;
      const cards = await page.$$eval(".card", (nodes) => nodes.length);

      // Only the newest entries come back, and nothing says that the rest is missing.
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(today);
      await scan(page);
      assert.equal((await stored(page)).lastScan.outcome, "incomplete");
      assert.equal((await stored(page)).completeScan, complete);
      assert.equal(await page.$$eval(".card", (nodes) => nodes.length), cards);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a video can be marked as watched, and the list follows YouTube"() {
    const history = makeHistory();
    Object.assign(history[57], { progress: 98, resumeAt: 0, duration: 42524 }); // Twelve hours, stopped in the credits: no position left.
    Object.assign(history[207], { duration: 373250, progress: 20, resumeAt: 74650 });
    history[107].membersOnly = true;
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      const titles = () => page.$$eval(".card .title", (nodes) => nodes.map((node) => node.textContent));
      await scan(page);
      assert.match(await text(page, "#members"), /^1 video on your list is now members-only/);
      const nearEnd = await page.$eval(".card:nth-child(2)", (card) => [card.querySelector(".left").textContent, card.querySelector(".title").href]);
      assert.match(nearEnd[0], /^14 min left/);
      assert.match(nearEnd[1], /&t=41673s$/);

      // Undo in time: nothing reaches YouTube.
      await page.click(".card .finish");
      await message(page, "Marking as watched: Video 7");
      await page.click("#undo");
      await page.waitForFunction(() => !document.querySelector(".busy"));
      assert.deepEqual(server.reports, []);

      // Two at a time, one of them almost at the end.
      await page.click(".card .finish");
      await page.click(".card:nth-child(2) .finish");
      await page.waitForFunction(() => document.querySelectorAll(".busy").length === 2);
      await page.waitForFunction(() => document.querySelector(".card .title").textContent === "Video 107");
      await message(page, "YouTube now shows it as watched");
      // A server that is a little behind still answers with the old bar. The videos must not return.
      await page.waitForFunction(() => !document.querySelector(".busy"));
      await new Promise((done) => setTimeout(done, 1300));
      const { fakeYouTube } = await import("./fake-youtube.mjs");
      const current = server.youtube;
      server.youtube = fakeYouTube(history.map((entry, index) => [7, 57].includes(index) ? { ...entry, progress: 40, resumeAt: 400 } : entry));
      await new Promise((done) => setTimeout(done, 3100));
      const asked = server.posts;
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      while (server.posts === asked) await new Promise((done) => setTimeout(done, 50));
      await new Promise((done) => setTimeout(done, 1000));
      assert.equal((await stored(page)).videos.filter(({ id }) => [videoId(7), videoId(57)].includes(id)).length, 0);
      server.youtube = current;
      assert.deepEqual([history[7].progress, history[57].progress], [100, 100]);
      assert.deepEqual(new Set(server.reports), new Set([videoId(7), videoId(57)]));
      assert.equal(Object.keys(server.views).length, 2, "one viewing for each video");

      // YouTube gives no address for a video this account cannot open.
      await page.click('[data-group="members"]');
      assert.deepEqual(await titles(), ["Video 107"]);
      await page.click(".card .finish");
      await message(page, "cannot be marked");
      assert.equal(await text(page, ".card .left"), "Not marked as watched");
      await page.click("#undo");
      await page.waitForFunction(() => document.querySelectorAll(".card").length !== 1);

      // Watched elsewhere: the card goes as soon as the dashboard is looked at again.
      Object.assign(history[157], { progress: 100, at: Date.now() / 1000 });
      server.youtube = fakeYouTube(history);
      await new Promise((done) => setTimeout(done, 3000));
      const [posts, started] = [server.posts, Date.now()];
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      await page.waitForFunction(() => document.querySelector(".card .title").textContent === "Video 207");
      assert.ok(Date.now() - started < 3000);
      assert.ok(server.posts - posts <= 2, `${server.posts - posts} requests for an update`);

      // YouTube keeps no position beyond 24 hours. Trying would only move the bar back.
      const reports = server.reports.length;
      await page.click(".card .finish");
      await message(page, "only the first 24 hours");
      assert.equal(server.reports.length, reports);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a song counts only in real time, even without its worker and the dashboard"() {
    const history = makeHistory();
    for (const [index, duration] of [[7, 16], [57, 12]]) Object.assign(history[index], { song: true, duration, progress: 1, resumeAt: 0 });
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.click(".card .finish");
      await page.click(".card:nth-child(2) .finish");
      await message(page, "only after its full length", 30000);
      assert.match(await text(page, ".card .left"), /^Marking, \d+ sec left$/);
      assert.equal(history[7].progress, 1);
      // Stop one of them. The other goes on without the dashboard, and after its worker has ended.
      await page.click(".card:nth-child(2) .remove");
      await page.waitForFunction(() => document.querySelectorAll(".busy").length === 1);
      await endWorker(browser);
      await page.evaluate(() => chrome.alarms.create("resume", { when: Date.now() + 1000, periodInMinutes: 0.5 }));
      const url = page.url();
      const other = await browser.newPage();
      await page.close();
      for (let wait = 0; wait < 180 && history[7].progress !== 100; wait += 1) await new Promise((done) => setTimeout(done, 250));
      assert.equal(history[7].progress, 100);
      assert.equal(history[57].progress, 1);
      assert.ok(Object.keys(server.views).length <= 3, "one viewing for each song, and one more after the worker has ended");
      await other.goto(url);
      await other.waitForFunction(() => document.querySelector(".card .title")?.textContent === "Video 57" && !document.querySelector(".busy"));
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking as watched never reports a false success, and each failure says why"() {
    const history = makeHistory();
    Object.assign(history[7], { song: true, duration: 4, progress: 1, resumeAt: 0 });
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      const failed = () => page.waitForFunction(() => document.querySelector(".failed .left")?.textContent === "Not marked as watched", { timeout: 120000 });

      // Watch history is turned off: the reports are accepted but never recorded.
      server.records = false;
      await page.click(".card .finish");
      await failed();
      await message(page, "Check that your watch history is turned on");
      assert.equal(Object.keys(server.views).length, 2, "never more than two viewings");
      server.records = true;

      // Signed out in the meantime.
      server.signedIn = false;
      await page.click("#undo"); // "Try again"
      await message(page, "not signed in", 30000);
      await failed();
      server.signedIn = true;

      // YouTube does not answer.
      server.fail = () => 503;
      await page.click(".card .finish");
      await message(page, "could not be reached", 60000);
      server.fail = null;
      assert.equal(history[7].progress, 1);
      assert.equal(await text(page, ".card .title"), "Video 7");

      await page.click("#undo"); // "Try again", and now it works.
      await page.waitForFunction(() => document.querySelector(".card .title").textContent === "Video 57", { timeout: 60000 });
      assert.equal(history[7].progress, 100);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "failures, stopping and signing out keep the list"() {
    const history = makeHistory();
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      // One reply in nine is a server error or a dropped connection. After an error the
      // browser itself holds back an extension's requests, so this takes up to half a minute.
      server.fail = (count) => count % 9 === 0 ? (count % 2 ? 503 : "drop") : null;
      await scan(page, 60000);
      assert.equal((await stored(page)).lastScan.outcome, "complete");
      assert.equal((await stored(page)).videos.length, 100);

      server.fail = () => 403; // Every request is refused: stop asking.
      await scan(page);
      assert.equal((await stored(page)).lastScan.outcome, "signedOut");
      server.fail = null;

      server.latency = 1500;
      await page.click("#scan");
      await page.waitForFunction(() => document.querySelector("#counter").textContent.includes("Videos read"));
      const pressed = Date.now();
      await page.click("#scan");
      await finished(page);
      assert.ok(Date.now() - pressed < 1000, "Stop must be immediate");
      assert.equal((await stored(page)).lastScan.outcome, "stopped");
      assert.equal((await stored(page)).videos.length, 100);

      server.signedIn = false;
      await scan(page);
      assert.equal((await stored(page)).lastScan.outcome, "signedOut");
      assert.equal(await page.$eval("#signIn", (link) => link.hidden), false);
      assert.equal((await stored(page)).videos.length, 100);

      await page.click("#settings");
      await page.click(".themes label:last-child");
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgb(255, 255, 255)");
      await page.reload();
      await page.waitForFunction(() => document.querySelector("#scan").textContent);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
      // Everything is deleted while the list is being brought up to date.
      server.signedIn = true;
      server.latency = 1500;
      await new Promise((done) => setTimeout(done, 3100));
      const asked = server.posts;
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      while (server.posts === asked) await new Promise((done) => setTimeout(done, 50));
      await page.click("#settings");
      await page.click("#reset");
      await page.click("#resetDialog .danger");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 0);
      await new Promise((done) => setTimeout(done, 2000));
      assert.deepEqual(await stored(page), {});
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "red");
    } finally { await browser.close(); server.close(); }
  },

  async "a scan continues while other tabs and windows are used"() {
    const history = makeHistory();
    const server = await startServer(history, { latency: 400 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await page.click("#scan");
      await page.waitForFunction(() => document.querySelector("#counter").textContent.includes("Videos read"));
      const before = server.posts;
      const other = await browser.newPage(); // Covers the dashboard, as switching tabs does.
      await other.bringToFront();
      await new Promise((done) => setTimeout(done, 2000));
      assert.ok(server.posts > before + 10, `only ${server.posts - before} requests while hidden`);
      const window = await other.createCDPSession();
      const { windowId } = await window.send("Browser.getWindowForTarget");
      await window.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
      const worker = await (await browser.waitForTarget((item) => item.type() === "service_worker")).worker();
      const read = () => worker.evaluate(async () => (await chrome.storage.local.get("lastScan")).lastScan);
      for (let wait = 0; wait < 60 && !await read(); wait += 1) await new Promise((done) => setTimeout(done, 250));
      assert.equal((await read())?.outcome, "complete");
      assert.equal((await read()).read, 5000);
    } finally { await browser.close(); server.close(); }
  },

  async "a scan survives losing its worker, and version 2 data is kept"() {
    const history = makeHistory();
    const server = await startServer(history, { latency: 250 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await page.evaluate(() => chrome.storage.local.set({ videos: [{ id: "oldsavedone", title: "From version 2", channel: "C",
        url: "https://www.youtube.com/watch?v=oldsavedone", thumbnail: "x", progress: 33, discoveredAt: "2026-11-26T00:00:00.000Z" }] }));
      await endWorker(browser);
      await page.click("#scan");
      // Results are saved during the scan, so a worker that ends loses nothing.
      await page.waitForFunction(async () => (await chrome.storage.local.get("videos")).videos.length > 1);
      await endWorker(browser);
      const partial = (await stored(page)).videos.length;
      assert.ok(partial > 1 && partial < 101, `${partial} videos saved`);
      // The dashboard is closed. Only the alarm is left to continue; bring it forward.
      await page.evaluate(() => chrome.alarms.create("resume", { when: Date.now() + 1000, periodInMinutes: 0.5 }));
      const url = page.url();
      const other = await browser.newPage();
      await page.close();
      await browser.waitForTarget((item) => item.type() === "service_worker");
      await new Promise((done) => setTimeout(done, 2500));
      await other.goto(url);
      await finished(other);
      const { videos, lastScan } = await stored(other);
      assert.equal(lastScan.outcome, "complete");
      assert.equal(videos.length, 101);
      assert.equal(videos.find((video) => video.id === "oldsavedone").progress, 33);
    } finally { await browser.close(); server.close(); }
  }
};

if (process.argv[1] === import.meta.filename) {
  const queue = Object.entries(checks).filter(([name]) => name.includes(process.argv[3] || ""));
  // Two browsers at a time: more of them slow each other down and time out.
  await Promise.all([1, 2].map(async () => {
    for (let next; (next = queue.shift());) {
      const [name, check] = next;
      const started = Date.now();
      try {
        await check();
        console.log(`ok    ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      } catch (error) {
        console.log(`FAIL  ${name}\n${error.stack}`);
        process.exitCode = 1;
      }
    }
  }));
}
