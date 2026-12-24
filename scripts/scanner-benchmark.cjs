// Controlled local fixture comparison, not a live YouTube/network benchmark.
// Requires Puppeteer, its browser, and the v2.1.4/v2.2.1 Git tags.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer");
const root = path.resolve(__dirname, "..");

(async () => {
  const browser = await puppeteer.launch({ headless: true,
    userDataDir: path.join(require("node:os").tmpdir(), "unfinished-benchmark-" + Date.now()) });
  try {
    const results = [];
    for (const ref of ["v2.1.4", "v2.2.1", "working-tree"]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.setRequestInterception(true);
      page.on("request", request => request.url() === "https://www.youtube.com/feed/history"
        ? request.respond({ contentType: "text/html", body: "<!doctype html><main id='fixture'></main>" })
        : request.abort());
      await page.goto("https://www.youtube.com/feed/history");
      await page.evaluate(() => {
        window.__YT_UNFINISHED_ENABLE_TEST_HOOKS__ = true;
        window.chrome = {
          storage: { onChanged: { addListener() {} } },
          runtime: { onMessage: { addListener() {} }, async sendMessage() { return { ok: false }; } }
        };
        const fragment = document.createDocumentFragment();
        for (let index = 0; index < 5000; index++) {
          const card = document.createElement("ytd-video-renderer");
          card.innerHTML = `<a id="video-title" href="/watch?v=video${index}">Video ${index}</a>
            <ytd-thumbnail-overlay-resume-playback-renderer>
              <div id="progress" style="width:25%"></div>
            </ytd-thumbnail-overlay-resume-playback-renderer>`;
          fragment.append(card);
        }
        document.querySelector("#fixture").append(fragment);
      });
      let source = ref === "working-tree" ? fs.readFileSync(path.join(root, "scanner.js"), "utf8")
        : execFileSync("git", ["show", `${ref}:scanner.js`], { cwd: root, encoding: "utf8" });
      // Add only the wait hook to historic revisions for an equal comparison.
      source = source.replace("{ mergeResults, finalizeResults, compactVideo }",
        "{ mergeResults, finalizeResults, compactVideo, collectVisible, waitForMutation }");
      source = source.replace("progressFromCard, collectVisible };",
        "progressFromCard, collectVisible, waitForMutation };");
      await page.addScriptTag({ content: source });
      const result = await page.evaluate(async () => {
        const hooks = window.__YT_UNFINISHED_TEST_HOOKS__;
        await hooks.collectVisible();
        const beginRescan = performance.now();
        await hooks.collectVisible();
        const cachedRescanMs = performance.now() - beginRescan;
        const beginSettle = performance.now();
        for (let round = 0; round < 5; round++) await hooks.waitForMutation(-1);
        return { cards: 5000, cachedRescanMs: Math.round(cachedRescanMs),
          fiveSettlesMs: Math.round(performance.now() - beginSettle) };
      });
      assert.deepEqual(errors, []);
      results.push({ ref, ...result });
      await page.close();
    }
    console.log(JSON.stringify(results, null, 2));
    const previous = results.find(result => result.ref === "v2.2.1");
    const current = results.find(result => result.ref === "working-tree");
    assert.ok(current.fiveSettlesMs < previous.fiveSettlesMs * 0.4,
      "Original mutation cadence was not restored");
    assert.ok(current.cachedRescanMs < previous.cachedRescanMs,
      "Cached rescan still contains excessive yields");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
