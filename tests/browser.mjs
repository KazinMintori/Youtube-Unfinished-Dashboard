// Runs the real extension in a real browser against the fake server.
//   npm install --no-save puppeteer && node tests/browser.mjs [path to Chrome or Edge] [part of a check's name]
// Set EXTENSION to a folder to check an unpacked release instead of the source.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { COOKIE, startServer } from "./fake-server.mjs";
import { zip } from "./takeout-fixture.mjs";

const { default: puppeteer } = await import(process.env.PUPPETEER || "puppeteer");
const NOW = Date.now() / 1000;
const videoId = (number) => `v${String(number).padStart(10, "0")}`;

export async function launch(server, options = {}) {
  // Edge can restart itself before Puppeteer has connected to the test profile.
  const edge = /msedge\.exe$/i.test(process.argv[2]);
  const browser = await puppeteer.launch({
    executablePath: process.argv[2] || undefined,
    pipe: true,
    enableExtensions: [resolve(process.env.EXTENSION || join(import.meta.dirname, ".."))],
    args: [`--host-resolver-rules=MAP www.youtube.com 127.0.0.1:${server.port}`, "--ignore-certificate-errors",
      ...(edge ? ["--edge-skip-compat-layer-relaunch"] : [])],
    ...options
  }).catch((error) => {
    server.close();
    throw error;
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
const jobs = (page) => page.evaluate(async () => (await chrome.storage.session.get("finishing")).finishing || {});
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

async function loadFile(page, file) {
  await page.click("#settings");
  await page.evaluate(({ name, encoded }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], name));
    const field = document.querySelector("#file");
    field.files = transfer.files;
    field.dispatchEvent(new Event("change"));
  }, { name: file.name, encoded: Buffer.from(await file.arrayBuffer()).toString("base64") });
  await page.waitForFunction(() => !document.querySelector("#settingsDialog").open);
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
  async "Google fills a missing name without replacing a newer YouTube title or position"() {
    const history = [
      { id: videoId(1), title: "", duration: 400, progress: 100, at: NOW - 30 },
      { id: videoId(2), title: "A new title", duration: 500, progress: 32, resumeAt: 160, at: NOW - 60 }
    ];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      const items = history.map(({ id }, index) => ({ title: "Watched History title " + index,
        titleUrl: "https://www.youtube.com/watch?v=" + id, time: "2018-01-01T00:00:00Z" }));
      await loadFile(page, new File([JSON.stringify(items)], "watch-history.json"));
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 2);
      const titles = () => page.$$eval(".card .title", (links) => links.map((a) => a.textContent));
      assert.deepEqual(await titles(), ["History title 0", "A new title"]);
      assert.deepEqual((await stored(page)).bars, { [videoId(1)]: 100, [videoId(2)]: 32 });
      await scan(page);
      await page.reload();
      await page.waitForSelector('[data-group="history"]', { visible: true });
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 2);
      assert.deepEqual(await titles(), ["History title 0", "A new title"]);
      assert.deepEqual(server.reports, []);
    } finally { await browser.close(); server.close(); }
  },

  async "names from old bars are fetched by exact ID without a watch or login, with native progress styling"() {
    const history = [
      { id: videoId(1), at: NOW, title: "Công nghệ & trò chơi 🎯", channel: "A channel" },
      { id: videoId(2), at: NOW, title: "Wrong video", thumbnailId: videoId(3) }
    ];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      const file = { format: "youtube-unfinished-dashboard", version: 2, videos: [],
        bars: { [videoId(1)]: 61, [videoId(2)]: 100, [videoId(3)]: null } };
      await loadFile(page, new File([JSON.stringify(file)], "backup.json"));
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelector(".card .title")?.textContent === "Công nghệ & trò chơi 🎯", { timeout: 6000 });
      assert.equal(await text(page, ".card .channel"), "A channel");
      assert.equal(await page.$eval(".card .title", (a) => a.title), history[0].title);
      assert.equal(await page.$$eval(".card .title", (links) => links.some((link) => link.textContent === "Wrong video" || /^v\d+$/.test(link.textContent))), false);
      const style = await page.$eval(".bar span", (el) => [getComputedStyle(el).height, getComputedStyle(el.parentElement).backgroundColor,
        getComputedStyle(el).backgroundImage, el.style.width]);
      assert.deepEqual(style, ["4px", "rgb(113, 113, 113)", "linear-gradient(90deg, rgb(255, 0, 51) 80%, rgb(255, 39, 145))", "61%"]);
      await page.reload();
      await page.waitForSelector('[data-group="history"]', { visible: true });
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelector(".card .title")?.textContent === "Công nghệ & trò chơi 🎯");
      assert.equal(server.lookups.filter((id) => id === videoId(1)).length, 1);
      assert.deepEqual(server.reports, []);
      assert.equal(server.posts, 0);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "all history includes finished videos, Google-only entries and unknown bars without guessing"() {
    const history = [
      { id: videoId(1), at: NOW - 10, duration: 541, progress: 100, title: "Already finished" },
      { id: videoId(2), at: NOW - 20, duration: 560, progress: null, title: "Forgotten" },
      { id: videoId(3), at: NOW - 30, duration: 720, progress: 25, resumeAt: 180, title: "In progress" },
      { id: videoId(1), at: NOW - 90000, duration: 541, progress: 83, title: "Earlier entry" },
      { id: videoId(3), at: NOW - 90010, duration: 720, progress: 100, title: "Earlier viewing" }
    ];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      const initial = await stored(page);
      assert.deepEqual(initial.videos.map(({ id }) => id), [videoId(3)]);
      assert.deepEqual([initial.bars[videoId(1)], initial.bars[videoId(3)]], [100, 25]);
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 3);
      const address = (selector) => page.$eval(selector + " .title", (node) => node.href);
      assert.match(await address(".card"), /watch\?v=v0000000001$/);
      assert.equal(await text(page, ".card .left"), "100% watched");
      assert.equal(await text(page, ".card:nth-child(2) .left"), "Progress unknown");
      assert.match(await address(".card:nth-child(3)"), /&t=180s$/);
      const takeout = [2, 4, 4].map((n) => ({ header: "YouTube", title: "Đã xem Movie " + n,
        titleUrl: "https://www.youtube.com/watch?v=" + videoId(n), time: "2016-07-18T01:02:03.000Z" }));
      await loadFile(page, new File([JSON.stringify(takeout)], "watch-history.json"));
      await page.waitForFunction(() => !document.querySelector("dialog[open]") && document.querySelectorAll(".card").length === 4);
      await page.select("#historyFilter", "google");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      assert.equal(await text(page, ".card .title"), "Movie 4");
      assert.equal(await text(page, ".card .left"), "Progress unknown");
      assert.equal(await page.$eval(".card .finish", (node) => node.hidden), false);
      assert.deepEqual(server.reports, []);
      assert.deepEqual((await stored(page)).bars, initial.bars);
      await page.reload();
      await page.waitForSelector('[data-group="history"]', { visible: true });
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 4);
      await page.type("#search", videoId(2));
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      assert.equal(await text(page, ".card .title"), "Forgotten");
      await page.click(".finish");
      await message(page, "YouTube now shows it as watched");
      assert.equal((await stored(page)).bars[videoId(2)], 100);
      assert.deepEqual(Object.values(server.views).map((view) => view.id), [videoId(2)]);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "Takeout ZIP works without a scan and round-trips through a backup, with no viewing reports"() {
    const server = await startServer([]);
    const { browser, page } = await launch(server, { headless: true });
    try {
      const items = Array.from({ length: 125 }, (_, i) => ({ title: "Watched Clip " + i,
        time: new Date((NOW - i * 80000) * 1000).toISOString(), titleUrl: "https://www.youtube.com/watch?v=" + videoId(i) }));
      const file = zip({ "search-history.json": "not a watch history", "watch-history.json": JSON.stringify(items) });
      await loadFile(page, file);
      await message(page, "125 videos added");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 60);
      assert.equal(await text(page, ".card .title"), "Clip 0");
      await page.click("#next");
      assert.equal(await text(page, "#range"), "61–120 of 125");
      await page.click("#next");
      assert.equal(await text(page, "#range"), "121–125 of 125");
      assert.equal(await page.$$eval(".card", (cards) => cards.length), 5);
      await page.select("#sort", "oldest");
      assert.equal(await text(page, ".card .title"), "Clip 124");
      await loadFile(page, file);
      await message(page, "0 videos added");
      await page.click("#settings");
      // Capture the exact bytes offered by the Save a backup button.
      const backup = await page.evaluate(async () => {
        const saved = new Promise((resolve) => {
          document.addEventListener("click", (event) => {
            if (!event.target.download) return;
            event.preventDefault();
            resolve(fetch(event.target.href).then((reply) => reply.text()));
          });
        });
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { document.body.append(this); click.call(this); this.remove(); };
        document.querySelector("#export").click();
        return saved;
      });
      assert.equal(JSON.parse(backup).archive.length, 125);
      await page.click("#settingsDialog menu button");
      await page.evaluate(() => chrome.runtime.sendMessage({ type: "reset" }));
      await page.waitForFunction(() => !document.querySelector(".card"));
      await loadFile(page, new File([backup], "saved.json"));
      await page.waitForSelector('[data-group="history"]', { visible: true });
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelector("#range").textContent.endsWith("of 125") && document.querySelector(".card"));
      assert.equal(await text(page, ".card .title"), "Clip 124");
      assert.deepEqual(server.reports, []);
      assert.equal(server.posts, 0);
    } finally { await browser.close(); server.close(); }
  },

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
      const measured = await tab.$eval(`a[href$="${videoId(7)}"] yt-thumbnail-view-model`, (picture) => {
        const style = getComputedStyle(picture, "::after");
        return [style.backgroundImage, style.backgroundColor, style.bottom];
      });
      assert.deepEqual(measured, ["linear-gradient(90deg, rgb(255, 0, 51) 80%, rgb(255, 39, 145))", "rgb(113, 113, 113)", "0px"]);
      assert.deepEqual(await barOf("withbar____"), [null, null], "YouTube's own bar stays");
      assert.deepEqual(await barOf("newvideo___"), [null, null], "not known before the next scan");
      await page.bringToFront(); // A covered page cannot be clicked.
      await scan(page);
      await tab.bringToFront();
      await tab.reload();
      for (let load = 0; load < 9 && !await tab.$('a[href$="newvideo___"]'); load += 1) await tab.evaluate("more()");
      await tab.waitForFunction(() => document.querySelector('a[href$="newvideo___"] [data-unfinished-bar="forgotten"]'));
      assert.deepEqual(await barOf("newvideo___"), ["forgotten", "4px 160px 0% 100%"]);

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
      assert.equal(await text(page, "#undo"), "Remove from YouTube History");
      await page.click("#undo");
      await page.waitForSelector("#eraseDialog[open]");
      assert.match(await text(page, "#eraseDialog p"), /“Video 107”/);
      await page.click('#eraseDialog [value="cancel"]');
      assert.deepEqual(server.erased, []);
      assert.deepEqual(await titles(), ["Video 107"]);
      await page.click(".failed .remove");
      await page.waitForFunction(() => document.querySelectorAll(".card").length !== 1);
      assert.deepEqual(await jobs(page), {});

      // Watched elsewhere: the card goes as soon as the dashboard is looked at again.
      Object.assign(history[157], { progress: 100, at: Date.now() / 1000 });
      server.youtube = fakeYouTube(history);
      await new Promise((done) => setTimeout(done, 3000));
      const [posts, started] = [server.posts, Date.now()];
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      await page.waitForFunction(() => document.querySelector(".card .title").textContent === "Video 207");
      assert.ok(Date.now() - started < 3000);
      assert.ok(server.posts - posts <= 2, `${server.posts - posts} requests for an update`);

      // YouTube keeps no position beyond 24 hours, yet a video of 103 hours gets its full bar.
      await page.click(".card .finish");
      await message(page, "YouTube now shows it as watched");
      assert.equal(history[207].progress, 100);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "Shift-click sends immediately after checking History, also for a 103-hour video"() {
    const history = [
      { id: videoId(1), at: NOW - 10, duration: 541, progress: 65, category: "Gaming" },
      { id: videoId(2), at: NOW - 20, duration: 373250, trackingLength: 86400, progress: 23, resumeAt: 86400 }
    ];
    const server = await startServer(history, { latency: 60, recordDelay: 0 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.evaluate(() => {
        window.states = [];
        chrome.storage.session.onChanged.addListener(({ finishing }) => {
          if (finishing) window.states.push(...Object.values(finishing.newValue).map(job => job.state));
        });
      });
      await page.keyboard.down("Shift");
      const start = Date.now();
      await page.click(".finish");
      await message(page, "YouTube now shows it as watched", 4000);
      console.log("Shift-click to confirmation (ms)", Date.now() - start);
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      await page.click(".finish");
      await page.keyboard.up("Shift");
      await page.waitForFunction(() => !document.querySelector(".card"), { timeout: 4000 });
      assert.equal(await page.evaluate(() => window.states.includes("waiting")), false);
      assert.deepEqual(Object.values(server.views).map(({ id, starts }) => [id, starts]), [[videoId(1), 1], [videoId(2), 1]]);
      assert.deepEqual(history.map(({ progress }) => progress), [100, 100]);
      assert.deepEqual((await stored(page)).videos, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking quickly retries the end of a 9:01 gaming video without another viewing"() {
    const history = [{ id: videoId(1), at: NOW - 500, duration: 541, progress: 99, category: "Gaming" }];
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      server.records = false;
      await page.click(".finish");
      await page.waitForFunction(async () => Object.values((await chrome.storage.session.get("finishing")).finishing || {})
        .some((job) => job.state === "checking"), { timeout: 12000 });
      assert.equal((await stored(page)).videos[0].progress, 99, "a 204 response does not count");
      assert.equal(history[0].progress, 99);
      server.records = true;
      await message(page, "YouTube now shows it as watched", 12000);
      const data = await stored(page);
      assert.deepEqual(data.videos, []);
      assert.equal(data.bars[videoId(1)], 100);
      assert.deepEqual(Object.values(server.views).map(({ starts, watched }) => [starts, watched]), [[1, 541]]);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking never starts a viewing for a finished or an inaccessible video"() {
    const history = [
      { id: videoId(2), at: NOW - 200, duration: 541, progress: 60 },
      { id: videoId(3), at: NOW - 300, duration: 270, progress: 20, membersOnly: true }
    ];
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      history[0].progress = 100; // Already watched on another device.
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      await page.click(".card:nth-child(1) .finish");
      await page.click(".card:nth-child(2) .finish");
      await page.waitForFunction(() => document.querySelectorAll(".card.failed").length === 1 && !document.querySelector(".busy"));
      assert.deepEqual((await stored(page)).videos.map(({ id }) => id), [videoId(3)]);
      assert.deepEqual(server.reports, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking can be cancelled after losing the worker and never comes back after reset"() {
    const history = [{ id: videoId(1), at: NOW - 500, duration: 541, progress: 98 }];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.click(".finish");
      await message(page, "Marking as watched");
      await endWorker(browser);
      await page.click("#undo");
      await page.waitForFunction(() => !document.querySelector(".busy"), { timeout: 3500 });
      assert.deepEqual(await jobs(page), {});
      assert.equal(await page.evaluate(async () => Boolean(await chrome.alarms.get("resume"))), false);
      await page.click(".finish");
      await message(page, "Marking as watched");
      await endWorker(browser);
      await page.evaluate(() => chrome.runtime.sendMessage({ type: "reset" }));
      await page.evaluate(() => chrome.runtime.sendMessage({ type: "resume" }));
      assert.deepEqual(await jobs(page), {});
      assert.deepEqual(await stored(page), {});
      assert.deepEqual(server.reports, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking resumes a delayed check without starting another viewing"() {
    const history = [{ id: videoId(1), at: NOW - 50, category: "Music", duration: 541, progress: 20 }];
    const server = await startServer(history, { latency: 60, recordDelay: 6200 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.click(".finish");
      await page.waitForFunction(async () => Object.values((await chrome.storage.session.get("finishing")).finishing || {})
        .some((job) => job.state === "checking"), { timeout: 12000 });
      assert.equal((await stored(page)).videos.length, 1);
      await endWorker(browser);
      await page.reload();
      await message(page, "YouTube now shows it as watched", 16000);
      assert.deepEqual(Object.values(server.views).map(({ starts }) => starts), [1]);
      assert.deepEqual((await stored(page)).videos, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a lost History connection stops a music check without replaying or pretending it succeeded"() {
    const history = [{ id: videoId(1), category: "Music", duration: 541, progress: 80, at: NOW - 100 }];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      server.records = false;
      server.fail = (_, url) => server.reports.length && url.includes("/browse?") ? 503 : null;
      await page.click(".finish");
      await page.waitForSelector("#sendNow", { visible: true });
      await page.click("#sendNow");
      await message(page, "could not be reached", 12500);
      assert.equal((await stored(page)).videos[0].progress, 80);
      assert.equal(Object.keys(server.views).length, 1);
      assert.equal((await jobs(page))[videoId(1)].state, "failed");
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "send now checks History after a lost reply and a stale server cannot undo it on restart"() {
    const history = [{ id: videoId(1), at: NOW - 500, duration: 541, progress: 41, membersOnly: true, playable: true }];
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      const stale = server.youtube;
      server.dropEnd = true;
      await page.click(".finish");
      await page.waitForSelector("#sendNow", { visible: true, timeout: 2500 });
      await page.click("#sendNow");
      await message(page, "YouTube now shows it as watched", 4500);
      assert.deepEqual((await stored(page)).videos, []);
      assert.deepEqual(Object.values(server.views).map(({ starts }) => starts), [1]);
      assert.equal(history[0].progress, 100);
      await endWorker(browser);
      server.youtube = stale;
      await scan(page);
      assert.equal((await stored(page)).bars[videoId(1)], 100);
      assert.deepEqual((await stored(page)).videos, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "marking accepts a full 103-hour History bar and refuses mismatched player URLs"() {
    const history = [
      { id: videoId(1), duration: 373250, at: NOW - 100, progress: 99, title: "Top 100,000 Moon Photos 🌕" },
      { id: videoId(2), duration: 541, at: NOW - 200, progress: 10, trackingId: videoId(1) }
    ];
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      history[0].progress = 100;
      // Its new position is visible only when searching History, beyond the first page.
      history.push(...Array.from({ length: 105 }, (_, i) => ({
        id: videoId(i + 10), at: NOW - i / 2, duration: 900, progress: 100, title: "Other"
      })));
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      await page.click(".finish");
      await message(page, "YouTube now shows it as watched", 3000);
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      await page.click(".finish");
      await page.waitForSelector(".failed", { timeout: 9000 });
      assert.deepEqual((await stored(page)).videos.map(({ id }) => id), [videoId(2)]);
      assert.deepEqual(server.reports, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a late confirmation clears the failure and the next scan keeps the confirmed position"() {
    const history = [{ id: videoId(1), at: NOW - 100, progress: 99, duration: 541, membersOnly: true }];
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.click(".finish");
      await message(page, "cannot be marked");
      history[0].progress = 100;
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      await scan(page);
      assert.deepEqual(await jobs(page), {});
      await page.click('[data-group="history"]');
      await page.waitForSelector(".card");
      assert.equal(await text(page, ".card .left"), "100% watched");
      assert.equal(await page.$eval(".card .finish", (button) => button.hidden), true);
      assert.deepEqual(server.reports, []);
    } finally { await browser.close(); server.close(); }
  },

  async "a members-only video can be removed from YouTube's History, and nothing else goes with it"() {
    const { history } = makeCutHistory();
    const [member, other] = [history[260], history[310]];
    Object.assign(member, { title: "For members", membersOnly: true, progress: 10, resumeAt: 8, duration: 1112 });
    Object.assign(other, { title: "Also for members", membersOnly: true, progress: 10, resumeAt: 2, duration: 979 });
    history.push({ ...member, at: member.at - 40 * 86400 });
    const rest = history.filter(({ id }) => id !== member.id).length;
    const server = await startServer(history, { latency: 60 });
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      await page.click('[data-group="members"]');
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 2);
      assert.equal(await page.$eval(".card .in-history", (button) => button.hidden), true);
      await page.click(".card .erase");
      await page.waitForSelector("#eraseDialog[open]");
      assert.match(await text(page, "#eraseDialog p"), /“For members”/);
      await page.keyboard.press("Escape");
      await new Promise((done) => setTimeout(done, 300));
      assert.deepEqual(server.erased, [], "nothing happens without the confirmation");
      await page.click(".card .erase");
      await page.click('#eraseDialog [value="delete"]');
      await message(page, "No longer in your YouTube History: For members");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      assert.deepEqual(server.erased, [`erase-${member.id}`]);
      assert.equal(history.length, rest);
      assert.equal(Object.hasOwn((await stored(page)).bars, member.id), false);

      // An answer that sounds like success is not enough: the video must really be gone.
      server.ignoreFeedback = true;
      await page.click(".card .erase");
      await page.click('#eraseDialog [value="delete"]');
      await message(page, "still shows “Also for members”", 30000);
      assert.deepEqual((await stored(page)).videos.filter((video) => video.membersOnly).map(({ id }) => id), [other.id]);
      // Only members-only videos can be removed, whatever a message asks for.
      const { ok } = await page.evaluate((id) => chrome.runtime.sendMessage({ type: "erase", id }), history[7].id);
      assert.equal(ok, false);
      await scan(page);
      await page.click('[data-group="history"]');
      await page.type("#search", "for members");
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 1);
      assert.equal(await text(page, ".card .title"), "Also for members");
      assert.equal(server.erased.length, 2);
      assert.deepEqual(server.reports, []);
      assert.deepEqual(server.problems, []);
    } finally { await browser.close(); server.close(); }
  },

  async "the History shortcut identifies the exact video and shows only its native bar"() {
    const history = [1, 2].map((n) => ({ id: videoId(n), at: NOW - n * 30, title: "Same title",
      duration: 500, progress: 30 }));
    const server = await startServer(history);
    const { browser, page } = await launch(server, { headless: true });
    try {
      await scan(page);
      for (const entry of history) entry.progress = null;
      server.youtube = (await import("./fake-youtube.mjs")).fakeYouTube(history);
      await page.click('[data-group="history"]');
      await page.waitForFunction(() => document.querySelectorAll(".card").length === 2);
      await page.click(".card:nth-child(2) .in-history");
      const tab = await (await browser.waitForTarget((target) => target.url().includes("history?query=Same%20title"))).page();
      await tab.waitForSelector("[data-unfinished-target]", { timeout: 3500 });
      assert.deepEqual(await tab.$$eval("[data-unfinished-target]", (nodes) => nodes.map((n) => n.href.slice(-11))), [videoId(2)]);
      assert.equal(await tab.$("[data-unfinished-target] [data-unfinished-bar]"), null);
      // On direct navigation YouTube can strip the query before it searches.
      server.clearQuery = true;
      await tab.reload();
      await tab.waitForFunction(() => document.title === "Results for Same title", { timeout: 3500 });
      await tab.waitForSelector("[data-unfinished-target]", { timeout: 3500 });
      assert.equal(await tab.$eval("[data-unfinished-target]", (link) => link.href.slice(-11)), videoId(2));
      await tab.type('input[name="query"]', " test");
      assert.equal(await tab.$eval('input[name="query"]', (input) => input.value), "Same title test");
      assert.deepEqual(server.reports, []);
      assert.equal((await stored(page)).videos.length, 2);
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
      await message(page, "in the background", 30000);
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
      assert.deepEqual(Object.values(server.views).map(({ starts }) => starts), [1, 1], "one playback per song across restarts");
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
      assert.equal(Object.keys(server.views).length, 1, "only one viewing, even when history is paused");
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
