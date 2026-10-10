const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadHooks(computedStyle = () => ({ getPropertyValue: () => "", transform: "none" })) {
  const window = {
    __YT_UNFINISHED_ENABLE_TEST_HOOKS__: true,
    addEventListener() {}
  };
  const document = { addEventListener() {} };
  const chrome = { runtime: { onMessage: { addListener() {} }, async sendMessage() { return { ok: false }; } } };
  const source = fs.readFileSync(path.join(__dirname, "..", "scanner.js"), "utf8");

  vm.runInNewContext(source, {
    window,
    document,
    chrome,
    location: { origin: "https://www.youtube.com", pathname: "/feed/history" },
    URL,
    Date,
    Map,
    Set,
    Promise,
    MutationObserver: class {},
    getComputedStyle: computedStyle,
    setTimeout,
    clearTimeout
  });

  return window.__YT_UNFINISHED_TEST_HOOKS__;
}

test("a completed full scan replaces stale dashboard results", () => {
  const { finalizeResults } = loadHooks();
  const existing = [
    { id: "now-complete", progress: 45 },
    { id: "still-unfinished", progress: 20 }
  ];
  const current = [
    { id: "now-complete", progress: 100 },
    { id: "still-unfinished", progress: 60 },
    { id: "new-unfinished", progress: 15 }
  ];

  const result = finalizeResults(existing, current, 1, 97, [], "completed");

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["still-unfinished", "new-unfinished"]
  );
});

function progressNode({ width = "", aria = "", rect = 40, parent = 200 } = {}) {
  return {
    style: { width, getPropertyValue: () => "" },
    getAttribute: (key) => key === "aria-valuenow" ? aria : "",
    getBoundingClientRect: () => ({ width: rect }),
    parentElement: { getBoundingClientRect: () => ({ width: parent }) }
  };
}

test("progress ignores overlay container width and measures pixel bars as a ratio", () => {
  const { progressFromCard } = loadHooks();
  const overlay = { ...progressNode({ width: "100%" }), querySelector: () => null };
  const bar = progressNode({ width: "40px" });
  const card = { querySelector: () => overlay,
    querySelectorAll: (selector) => selector.includes("#progress") ? [bar] : [] };
  assert.equal(progressFromCard(card), 20);
});

test("progress uses a percentage from the actual bar", () => {
  const { progressFromCard } = loadHooks();
  const bar = progressNode({ width: "43.5%" });
  assert.equal(progressFromCard({ querySelector: () => null, querySelectorAll: () => [bar] }), 43.5);
});

function scannerHarness(options = {}) {
  let now = 100000;
  let listener;
  let finished;
  let metadataReads = 0;
  let reportCount = 0;
  const lockState = { held: false, released: false, requests: 0 };
  const storage = { scanControl: { active: true, sessionId: "test-session" }, videos: [] };
  const writes = [];
  const waits = [];
  const root = { scrollTop: 0, scrollHeight: options.atBottom ? 800 : 10000, scrollTo() {}, scrollBy() {} };
  const link = { href: "https://www.youtube.com/watch?v=abc", matches: () => true,
    getAttribute: () => "A video", textContent: "A video" };
  const bar = progressNode({ width: "25%" });
  const card = {
    matches: () => false, scrollIntoView() {},
    querySelectorAll(selector) {
      if (selector.startsWith("a[")) { metadataReads++; now += options.metadataCostMs || 0; return [link]; }
      return selector.includes("#progress") ? [bar] : [];
    },
    querySelector: (selector) => selector.startsWith("#video-title") ? link : null
  };
  const cards = Array.from({ length: options.cardCount || 1 }, () => ({ ...card }));
  const document = {
    scrollingElement: root, documentElement: root, hidden: Boolean(options.hidden), addEventListener() {},
    querySelector: (selector) => selector === "ytd-browse" ? null : card,
    querySelectorAll: (selector) => {
      if (selector.includes("spinner")) return options.loading ? [{ getBoundingClientRect: () => ({ height: 20 }) }] : [];
      if (selector === "ytd-continuation-item-renderer") return options.continuation ? [{ getBoundingClientRect: () => ({ height: 20 }) }] : [];
      return cards;
    }
  };
  const window = { __YT_UNFINISHED_ENABLE_TEST_HOOKS__: true, innerHeight: 800, scrollY: 0,
    dispatchEvent() {}, addEventListener() {} };
  const chrome = {
    storage: { local: { async get(keys) {
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]]));
    } } },
    runtime: {
      onMessage: { addListener(value) { listener = value; } },
      async sendMessage(message) {
        if (message.type === "SCAN_WAIT_REQUEST") {
          waits.push({ delay: message.delayMs, background: true });
          now += message.delayMs;
          await new Promise(setImmediate);
          return { ok: Boolean(storage.scanControl?.active) };
        }
        if (message.type === "SCANNER_READY") return { ok: false };
        if (message.type === "SCAN_FINISHED") { finished = message; return { ok: true }; }
        if (message.type === "SCAN_STORE_REQUEST") {
          writes.push(message.values);
          Object.assign(storage, structuredClone(message.values));
          if (message.values.scanState?.scanning) {
            reportCount++;
            if (options.stopOnReport === reportCount) {
              listener({ type: "STOP_SCAN", sessionId: "test-session" }, {}, () => {});
            }
            if (options.resetOnReport === reportCount) {
              storage.scanControl = null;
              listener({ type: "RESET_SCANNER" }, {}, () => {});
            }
          }
        }
        return { ok: true };
      }
    }
  };
  class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "scanner.js"), "utf8"), {
    window, document, chrome, Date: TestDate, URL, Map, Set, Promise,
    location: { origin: "https://www.youtube.com", pathname: "/feed/history" },
    navigator: { onLine: !options.offline, locks: options.locks ? {
      async request(name, config, callback) {
        lockState.requests++;
        assert.match(name, /^youtube-unfinished-scan:/);
        assert.equal(config.ifAvailable, true);
        lockState.held = true;
        await callback({ name });
        lockState.held = false;
        lockState.released = true;
      }
    } : undefined },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class {},
    getComputedStyle: () => ({ getPropertyValue: () => "", transform: "none" }),
    setTimeout(callback, ms) {
      waits.push({ delay: ms, background: false });
      return setImmediate(() => { now += ms; callback(); });
    },
    clearTimeout: clearImmediate
  });
  return { storage, writes, waits, lockState, get elapsedMs() { return now - 100000; },
    get finished() { return finished; }, get metadataReads() { return metadataReads; },
    hide() { document.hidden = true; },
    stop() { listener({ type: "STOP_SCAN", sessionId: "test-session" }, {}, () => {}); },
    start() { listener({ type: "START_SCAN", sessionId: "test-session", mode: "fresh" }, {}, () => {}); },
    collect: window.__YT_UNFINISHED_TEST_HOOKS__.collectVisible,
    waitForMutation: window.__YT_UNFINISHED_TEST_HOOKS__.waitForMutation };
}

async function settleUntil(predicate) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail("scanner did not settle within the bounded test run");
}

test("unchanged DOM cards are parsed once across repeated collection rounds", async () => {
  const harness = scannerHarness();
  await harness.collect();
  await harness.collect();
  await harness.collect();
  assert.equal(harness.metadataReads, 1);
});

test("post-mutation collection uses the original 200 ms settling delay", async () => {
  const harness = scannerHarness();
  // A different epoch means the mutation already arrived; no polling is needed.
  await harness.waitForMutation(-1);
  assert.equal(harness.elapsedMs, 200);
  assert.deepEqual(harness.waits.map(wait => wait.delay), [200]);
});

test("cached history does not insert a timer after every 40 cards", async () => {
  const harness = scannerHarness({ cardCount: 5000 });
  await harness.collect();
  const parsed = harness.metadataReads;
  const waits = harness.waits.length;
  await harness.collect();
  assert.equal(harness.metadataReads, parsed);
  assert.equal(harness.waits.length, waits);
  assert.equal(harness.elapsedMs, 0);
});

test("expensive card processing still yields to keep Stop responsive", async () => {
  const harness = scannerHarness({ cardCount: 120, metadataCostMs: 1 });
  await harness.collect();
  assert.ok(harness.waits.length >= 8);
  assert.ok(harness.waits.every(wait => wait.delay === 0));
  assert.equal(harness.metadataReads, 120);
});

test("a perpetual loader away from the bottom terminates with partial results", async () => {
  const harness = scannerHarness({ loading: true });
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "stalled");
  assert.equal(harness.storage.scanState.scanning, false);
  assert.equal(harness.storage.videos[0].progress, 25);
  assert.ok(harness.metadataReads <= 2);
  assert.deepEqual(harness.storage.scanRecoveryCheckpoint.candidateIds, ["abc"]);
  assert.equal(harness.storage.scanRecoveryCheckpoint.candidates, undefined);
});

test("Stop works while waiting offline", async () => {
  const harness = scannerHarness({ offline: true, stopOnReport: 1 });
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "stopped");
  assert.equal(harness.storage.scanState.scanning, false);
});

test("a visible continuation without a spinner cannot trigger authoritative cleanup", async () => {
  const harness = scannerHarness({ atBottom: true, continuation: true });
  harness.storage.videos = [{ id: "older-unseen", progress: 35 }];
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "stalled");
  assert.ok(harness.storage.videos.some(video => video.id === "older-unseen"));
});

test("reaching the bottom with no continuation completes the scan", async () => {
  const harness = scannerHarness({ atBottom: true });
  harness.storage.videos = [{ id: "deleted", progress: 35 }];
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.equal(harness.storage.videos.length, 1);
  assert.equal(harness.storage.videos[0].id, "abc");
  assert.equal(harness.storage.scanRecoveryCheckpoint, null);
});

test("a scaled percentage bar uses the visible progress", () => {
  const { progressFromCard } = loadHooks(() => ({ getPropertyValue: () => "", transform: "matrix(0.3, 0, 0, 1, 0, 0)" }));
  const bar = progressNode({ width: "100%" });
  assert.equal(progressFromCard({ querySelector: () => null, querySelectorAll: () => [bar] }), 30);
});

test("reset cancels the content loop without persisting another snapshot", async () => {
  const harness = scannerHarness({ resetOnReport: 1 });
  harness.start();
  await settleUntil(() => harness.storage.scanControl === null);
  const count = harness.writes.length;
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  assert.equal(harness.writes.length, count);
  assert.equal(harness.finished, undefined);
});

test("switching tabs retains the scan lock and background scanning continues", async () => {
  const harness = scannerHarness({ locks: true, atBottom: true });
  harness.start();
  await settleUntil(() => harness.lockState.held);
  harness.hide();
  assert.equal(harness.lockState.held, true);
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  await settleUntil(() => harness.lockState.released);
  assert.equal(harness.lockState.held, false);
});

test("Stop releases the Web Lock while scanning offline in the background", async () => {
  const harness = scannerHarness({ locks: true, hidden: true, offline: true });
  harness.start();
  await settleUntil(() => harness.lockState.held);
  harness.stop();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "stopped");
  assert.equal(harness.lockState.released, true);
});

test("reset releases the scan lock without reviving background work", async () => {
  const harness = scannerHarness({ locks: true, hidden: true, resetOnReport: 1 });
  harness.start();
  await settleUntil(() => harness.lockState.released);
  assert.equal(harness.lockState.held, false);
  assert.equal(harness.finished, undefined);
});

test("a completed full scan removes videos deleted from watch history", () => {
  const { finalizeResults } = loadHooks();
  const existing = [
    { id: "deleted-from-history", progress: 40 },
    { id: "still-in-history", progress: 20 }
  ];
  const current = [{ id: "still-in-history", progress: 35 }];

  const result = finalizeResults(existing, current, 1, 97, [], "completed");

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["still-in-history"]
  );
});

test("a partial scan preserves old results that it has not reached", () => {
  const { finalizeResults } = loadHooks();
  const existing = [{ id: "older-unseen-video", progress: 40 }];
  const current = [{ id: "recent-video", progress: 30 }];

  const result = finalizeResults(existing, current, 1, 97, [], "stopped");

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["older-unseen-video", "recent-video"]
  );
});

test("a partial scan removes a stale result once that video is observed as complete", () => {
  const { finalizeResults } = loadHooks();
  const existing = [
    { id: "now-complete", progress: 40 },
    { id: "older-unseen-video", progress: 25 }
  ];
  const current = [{ id: "now-complete", progress: 100 }];

  const result = finalizeResults(
    existing,
    current,
    1,
    97,
    [],
    "stopped",
    new Set(["now-complete"])
  );

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["older-unseen-video"]
  );
});

test("an observed card with no progress removes its stale dashboard result", () => {
  const { mergeResults } = loadHooks();
  const existing = [{ id: "watched-without-progress-bar", progress: 35 }];

  const result = mergeResults(
    existing,
    [],
    1,
    97,
    [],
    new Set(["watched-without-progress-bar"])
  );

  assert.deepEqual(Array.from(result), []);
});
