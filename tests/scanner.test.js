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
  const chrome = {
    storage: { onChanged: { addListener() {} } },
    runtime: { onMessage: { addListener() {} }, async sendMessage() { return { ok: false }; } }
  };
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

test("a completed scan updates readable entries and removes a confirmed finished entry", () => {
  const { mergeResults } = loadHooks();
  const existing = [
    { id: "now-complete", progress: 45 },
    { id: "still-unfinished", progress: 20 }
  ];
  const current = [
    { id: "now-complete", progress: 100 },
    { id: "still-unfinished", progress: 60 },
    { id: "new-unfinished", progress: 15 }
  ];

  const result = mergeResults(existing, current, 1, 97);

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
  let mutationCallback;
  let continuationAttempts = 0;
  let firstWorkerWaitFailed = false;
  let linksReady = !options.delayedLinks;
  const lockState = { held: false, released: false, requests: 0 };
  const storage = { scanControl: { active: true, sessionId: "test-session" }, videos: [], ...options.storage };
  const writes = [];
  const waits = [];
  const visibilityListeners = new Set();
  const root = { scrollTop: 0, scrollHeight: options.atBottom ? 800 : 10000, scrollTo() {}, scrollBy() {} };
  const bar = progressNode({ width: options.progressWidth || "25%" });
  const createCard = (id) => {
    const badge = options.badges?.[id];
    const link = { href: `https://www.youtube.com/watch?v=${id}`, matches: () => true,
      nodeType: 1, closest: () => card, getAttribute: () => `Video ${id}`, textContent: `Video ${id}` };
    const card = {
      className: options.noVideoLink ? `content-id-${id}` : "",
      matches: () => false, scrollIntoView() {},
      querySelectorAll(selector) {
        if (selector.startsWith("a[")) {
          metadataReads++;
          now += options.metadataCostMs || 0;
          return linksReady && !options.noVideoLink ? [link] : [];
        }
        if (selector.includes("badge-shape") && badge) return [{
          matches: () => Boolean(badge.legacy), getAttribute: () => null, textContent: badge.label || ""
        }];
        return selector.includes("#progress") && !options.missingProgress ? [bar] : [];
      },
      querySelector: (selector) => selector.startsWith("#video-title") ? link : null
    };
    card.link = link;
    return card;
  };
  const cards = (options.cardIds || Array(options.cardCount || 1).fill("abc")).map(createCard);
  let hasContinuation = Boolean(options.continuation || options.visibilityGatedPagination || options.loadMoreButton);
  function loadContinuation() {
    if (!hasContinuation) return;
    hasContinuation = false;
    cards.push(createCard("next"));
    mutationCallback?.([{
      target: { nodeType: 1, closest: () => null },
      addedNodes: [{ nodeType: 1, matches: () => true }]
    }]);
  }
  const continuation = {
    getClientRects: () => options.hiddenContinuation ? [] : [{}],
    getBoundingClientRect: () => ({ top: 780, bottom: 800, width: 200, height: 20 }),
    querySelector: () => options.loadMoreButton ? loadMoreButton : null,
    scrollIntoView() {
      continuationAttempts++;
      if (options.visibilityGatedPagination && !document.hidden) loadContinuation();
    }
  };
  const loadMoreButton = { getClientRects: () => [{}], getAttribute: () => null, click: loadContinuation };
  const document = {
    scrollingElement: root, documentElement: root, hidden: Boolean(options.hidden),
    addEventListener(type, listener) { if (type === "visibilitychange") visibilityListeners.add(listener); },
    removeEventListener(type, listener) { if (type === "visibilitychange") visibilityListeners.delete(listener); },
    querySelector: (selector) => {
      if (selector === "ytd-browse") return null;
      if (selector === "ytd-continuation-item-renderer") return hasContinuation ? continuation : null;
      return cards[0];
    },
    querySelectorAll: (selector) => {
      if (selector.includes("spinner")) return options.loading ? [{ getBoundingClientRect: () => ({ height: 20 }) }] : [];
      if (selector.startsWith("ytd-continuation-item-renderer")) return hasContinuation ? [continuation] : [];
      return cards;
    }
  };
  const window = { __YT_UNFINISHED_ENABLE_TEST_HOOKS__: true, innerHeight: 800, scrollY: 0,
    dispatchEvent() {}, addEventListener() {} };
  const chrome = {
    storage: {
      onChanged: { addListener() {} },
      local: { async get(keys) {
        return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]]));
      } }
    },
    runtime: {
      onMessage: { addListener(value) { listener = value; } },
      async sendMessage(message) {
        if (message.type === "SCAN_WAIT_REQUEST") {
          waits.push({ delay: message.delayMs, background: true });
          if (options.failFirstWorkerWait && !firstWorkerWaitFailed) {
            firstWorkerWaitFailed = true;
            throw new Error("Transient extension messaging failure");
          }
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
    MutationObserver: class {
      constructor(callback) { mutationCallback = callback; }
      observe() {}
      disconnect() {}
    },
    Event: class {},
    getComputedStyle: () => ({ getPropertyValue: () => "", transform: "none" }),
    setTimeout(callback, ms) {
      waits.push({ delay: ms, background: false });
      return setImmediate(() => { now += ms; callback(); });
    },
    clearTimeout: clearImmediate
  });
  function setHidden(hidden) {
    document.hidden = hidden;
    for (const listener of visibilityListeners) listener();
  }
  return { storage, writes, waits, lockState, get elapsedMs() { return now - 100000; },
    get finished() { return finished; }, get metadataReads() { return metadataReads; },
    get continuationAttempts() { return continuationAttempts; },
    advanceTime(ms) { now += ms; },
    hide() { setHidden(true); },
    show() { setHidden(false); },
    loadContinuation,
    loadLinks() {
      linksReady = true;
      mutationCallback?.(cards.map((card) => ({ target: card.link, type: "attributes", attributeName: "href" })));
    },
    stop() { listener({ type: "STOP_SCAN", sessionId: "test-session" }, {}, () => {}); },
    start(mode = "fresh") { listener({ type: "START_SCAN", sessionId: "test-session", mode }, {}, () => {}); },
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
  assert.deepEqual(Array.from(harness.storage.videos, video => video.id).sort(), ["abc", "deleted"]);
  assert.equal(harness.storage.scanRecoveryCheckpoint, null);
});

test("a leftover continuation with no layout does not prevent completion", async () => {
  const harness = scannerHarness({ atBottom: true, continuation: true, hiddenContinuation: true });
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.equal(harness.continuationAttempts, 0);
});

test("a hidden scan that completes after six cards preserves the previously saved library", async () => {
  const cardIds = Array.from({ length: 6 }, (_, index) => `today-${index}`);
  const harness = scannerHarness({ hidden: true, atBottom: true, cardIds });
  const saved = Array.from({ length: 117 }, (_, index) => ({ id: `yesterday-${index}`, progress: 40 }));
  harness.storage.videos = saved;
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.equal(harness.storage.scanState.scanned, 6);
  assert.equal(harness.storage.videos.length, 123);
  assert.ok(saved.every(({ id }) => harness.storage.videos.some((video) => video.id === id)));
});

test("History placeholders cannot complete a scan before the video links arrive", async () => {
  const harness = scannerHarness({ atBottom: true, delayedLinks: true });
  harness.start();
  await settleUntil(() => harness.waits.some(({ delay }) => delay === 750) || harness.finished);
  assert.equal(harness.finished, undefined);
  assert.ok(harness.waits.some(({ delay }) => delay === 750));
  harness.loadLinks();
  await settleUntil(() => harness.finished);
  assert.equal(harness.storage.scanState.scanned, 1);
  assert.equal(harness.storage.videos[0].id, "abc");
});

test("late video links wake a parked scan even when the History tab stays hidden", async () => {
  const harness = scannerHarness({ atBottom: true, hidden: true, delayedLinks: true });
  harness.start();
  await settleUntil(() => harness.storage.scanState?.phase === "waitingForHistoryTab");
  harness.loadLinks();
  await settleUntil(() => harness.finished);
  assert.equal(harness.storage.scanState.reason, "completed");
  assert.equal(harness.storage.videos[0].id, "abc");
});

test("a reloaded History document restores the checkpoint for its active session", async () => {
  const harness = scannerHarness({ atBottom: true, storage: {
    scanRecoveryCheckpoint: { sessionId: "test-session", totalScanned: 3, seenIds: ["abc", "older", "oldest"] }
  } });
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.storage.scanState.scanned, 3);
});

test("a hidden tab uses the load-more button in the first pagination round", async () => {
  const harness = scannerHarness({ hidden: true, atBottom: true, loadMoreButton: true });
  harness.start();
  await settleUntil(() => harness.storage.scanState?.scanned === 2);
  assert.equal(harness.storage.scanState.scrolls, 1);
  assert.equal(harness.storage.scanState.phase, "scanningInBackground");
  assert.deepEqual(harness.waits.slice(0, 2).map(({ delay }) => delay), [400, 200]);
  harness.stop();
  await settleUntil(() => harness.finished);
});

test("a recent scan saves only the initial History batch and preserves older results", async () => {
  const older = { id: "older", progress: 37, membersOnly: true };
  const marker = { headAnchorIds: ["older"] };
  const harness = scannerHarness({ atBottom: true, hidden: true, loadMoreButton: true,
    cardIds: ["recent-a", "recent-b"], storage: { videos: [older], scanCompletedMarker: marker } });
  harness.start("recent");
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "synced");
  assert.equal(harness.storage.scanState.scanned, 2);
  assert.equal(harness.storage.scanState.scrolls, 0);
  assert.equal(harness.continuationAttempts, 0);
  assert.equal(harness.storage.videos.length, 3);
  assert.deepEqual(harness.storage.videos.find((video) => video.id === older.id), older);
  assert.deepEqual(harness.storage.scanCompletedMarker, marker);
  assert.ok(harness.elapsedMs <= 1500);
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

test("a hidden continuation survives the stall deadline and resumes in the same scan on return", async () => {
  const harness = scannerHarness({ locks: true, atBottom: true, hidden: true, visibilityGatedPagination: true });
  harness.storage.videos = [{ id: "unseen", progress: 30 }];
  harness.start();

  await settleUntil(() => harness.writes.some(({ scanState }) => scanState?.phase === "scanningInBackground"));
  await settleUntil(() => harness.storage.scanState.phase === "waitingForHistoryTab");
  assert.equal(harness.storage.scanState.scanning, true);
  assert.equal(harness.storage.scanState.scanned, 1);
  assert.ok(harness.continuationAttempts > 0);
  assert.ok(harness.storage.videos.some(({ id }) => id === "unseen"));

  harness.advanceTime(95000);
  await new Promise(setImmediate);
  assert.equal(harness.storage.scanState.scanning, true);
  assert.equal(harness.finished, undefined);
  assert.equal(harness.lockState.held, true);

  harness.show();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.deepEqual(harness.storage.videos.map(({ id }) => id).sort(), ["abc", "next", "unseen"]);
  assert.equal(harness.lockState.requests, 1);
});

test("Stop releases the scan parked on a hidden continuation", async () => {
  const harness = scannerHarness({ locks: true, hidden: true, atBottom: true, continuation: true });
  harness.start();
  await settleUntil(() => harness.storage.scanState?.phase === "waitingForHistoryTab");
  harness.stop();

  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "stopped");
  assert.equal(harness.lockState.released, true);
  assert.deepEqual(harness.storage.scanRecoveryCheckpoint.candidateIds, ["abc"]);
});

test("a late History batch wakes the parked scan while the tab is still hidden", async () => {
  const harness = scannerHarness({ hidden: true, atBottom: true, continuation: true });
  harness.start();
  await settleUntil(() => harness.storage.scanState?.phase === "waitingForHistoryTab");
  harness.loadContinuation();

  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.ok(harness.writes.some(({ scanState }) =>
    scanState?.phase === "scanningInBackground" && scanState.scanned === 2));
  assert.deepEqual(harness.storage.videos.map(({ id }) => id).sort(), ["abc", "next"]);
});

test("worker pacing begins before leaving the tab and a transient message failure does not end the scan", async () => {
  const harness = scannerHarness({ atBottom: true, failFirstWorkerWait: true });
  harness.start();
  await settleUntil(() => harness.waits.some(({ background }) => background));
  assert.equal(harness.waits[0].background, true);
  harness.hide();
  await settleUntil(() => harness.finished);
  assert.equal(harness.finished.reason, "completed");
  assert.ok(harness.waits.filter(({ background }) => background).length > 1);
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

test("a scan keeps videos when their absence from YouTube History is inconclusive", () => {
  const { mergeResults } = loadHooks();
  const existing = [
    { id: "deleted-from-history", progress: 40 },
    { id: "still-in-history", progress: 20 }
  ];
  const current = [{ id: "still-in-history", progress: 35 }];

  const result = mergeResults(existing, current, 1, 97);

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["deleted-from-history", "still-in-history"]
  );
});

test("a partial scan preserves old results that it has not reached", () => {
  const { mergeResults } = loadHooks();
  const existing = [{ id: "older-unseen-video", progress: 40 }];
  const current = [{ id: "recent-video", progress: 30 }];

  const result = mergeResults(existing, current, 1, 97);

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["older-unseen-video", "recent-video"]
  );
});

test("a partial scan removes a stale result once that video is observed as complete", () => {
  const { mergeResults } = loadHooks();
  const existing = [
    { id: "now-complete", progress: 40 },
    { id: "older-unseen-video", progress: 25 }
  ];
  const current = [{ id: "now-complete", progress: 100 }];

  const result = mergeResults(
    existing,
    current,
    1,
    97,
    [],
    new Set(["now-complete"])
  );

  assert.deepEqual(
    Array.from(result, (video) => video.id),
    ["older-unseen-video"]
  );
});

test("a confirmed reading outside the configured range removes its stale dashboard result", () => {
  const { mergeResults } = loadHooks();
  const existing = [{ id: "almost-finished", progress: 35 }];

  const result = mergeResults(
    existing,
    [{ id: "almost-finished", progress: 99 }],
    1,
    97,
    [],
    new Set(["almost-finished"])
  );

  assert.deepEqual(Array.from(result), []);
});

test("a completed scan keeps unreadable and unseen entries but removes a confirmed finished entry", () => {
  const { mergeResults } = loadHooks();
  const existing = [
    { id: "unreadable", progress: 35 },
    { id: "deleted", progress: 25 },
    { id: "finished", progress: 65 }
  ];
  const observedIds = new Set(["unreadable", "finished", "new"]);
  const unknownIds = new Set(["unreadable"]);

  const result = mergeResults(existing, [{ id: "new", progress: 50 }], 1, 97, [], observedIds, unknownIds);

  assert.deepEqual(Array.from(result, (video) => video.id), ["unreadable", "deleted", "new"]);
});

test("missing progress preserves saved videos during a scan and at its end", async () => {
  const harness = scannerHarness({ atBottom: true, missingProgress: true });
  const previous = [{ id: "abc", progress: 35 }, { id: "unseen", progress: 25 }];
  harness.storage.videos = structuredClone(previous);
  harness.start();
  await settleUntil(() => harness.finished);

  assert.equal(harness.finished.reason, "progressUnavailable");
  assert.deepEqual(harness.storage.videos, previous);
  const snapshots = harness.writes.filter(({ videos }) => Array.isArray(videos));
  assert.equal(snapshots.length, 1, "unreadable cards should not trigger a live library rewrite");
  for (const { videos } of snapshots) assert.deepEqual(Array.from(videos), previous);
});

test("a members-only badge updates an existing video even when its progress disappears", async () => {
  const harness = scannerHarness({ atBottom: true, missingProgress: true,
    cardIds: ["abc", "untracked"], badges: { abc: { label: "Chỉ dành cho hội viên" }, untracked: { legacy: true } }
  });
  const saved = { id: "abc", title: "Original title", progress: 35, discoveredAt: "2025-01-01T00:00:00Z" };
  harness.storage.videos = [saved];
  harness.start();
  await settleUntil(() => harness.finished);
  assert.deepEqual(harness.storage.videos, [{ ...saved, membersOnly: true }]);
  assert.ok(harness.writes.some(({ scanLiveResults, videos }) => scanLiveResults?.active && videos[0].membersOnly));
});

test("members-only badges do not require English text or match early-access labels", async () => {
  const harness = scannerHarness({ atBottom: true, cardIds: ["legacy", "modern", "early", "former"],
    badges: { legacy: { legacy: true }, modern: { label: "メンバー限定" }, early: { label: "Members first" } }
  });
  harness.storage.videos = [{ id: "former", progress: 35, membersOnly: true }];
  harness.start();
  await settleUntil(() => harness.finished);
  const videos = new Map(harness.storage.videos.map((video) => [video.id, video]));
  assert.equal(videos.get("legacy").membersOnly, true);
  assert.equal(videos.get("modern").membersOnly, true);
  assert.equal(videos.get("early").membersOnly, undefined);
  assert.equal(videos.get("former").membersOnly, undefined);
  assert.equal(videos.get("former").progress, 25);
});

test("a members-only card with no link retains its previous progress and stays in the library", async () => {
  const id = "members0001";
  const saved = { id, title: "Saved title", progress: 38 };
  const harness = scannerHarness({ atBottom: true, cardIds: [id], noVideoLink: true,
    progressWidth: "100%", badges: { [id]: { label: "Members only" } }, storage: { videos: [saved] }
  });
  harness.start();
  await settleUntil(() => harness.finished);
  assert.equal(harness.storage.scanState.scanned, 1);
  assert.deepEqual(harness.storage.videos, [{ ...saved, membersOnly: true }]);
});
