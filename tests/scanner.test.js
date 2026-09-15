const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadHooks() {
  const window = {
    __YT_UNFINISHED_ENABLE_TEST_HOOKS__: true,
    addEventListener() {}
  };
  const document = { addEventListener() {} };
  const chrome = { runtime: { onMessage: { addListener() {} } } };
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
    getComputedStyle() { return {}; },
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
