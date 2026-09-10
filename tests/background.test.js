const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createHarness(initialStorage = {}) {
  const storage = structuredClone(initialStorage);
  const sentMessages = [];
  let messageListener;
  const historyTab = {
    id: 7,
    url: "https://www.youtube.com/feed/history",
    status: "complete",
    discarded: false,
    autoDiscardable: true
  };

  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const requested = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(requested.map((key) => [key, storage[key]]));
        },
        async set(values) {
          Object.assign(storage, structuredClone(values));
        },
        async remove(key) {
          delete storage[key];
        }
      }
    },
    tabs: {
      async query() { return [historyTab]; },
      async create(values) { return { ...historyTab, ...values }; },
      async get() { return historyTab; },
      async reload() {},
      async update(tabId, values) {
        Object.assign(historyTab, values);
        return historyTab;
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        return { ok: true };
      },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    alarms: {
      async create() {},
      async clear() {},
      onAlarm: { addListener() {} }
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: {
        addListener(listener) { messageListener = listener; }
      },
      getURL(value) { return value; }
    }
  };

  const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  vm.runInNewContext(source, {
    chrome,
    crypto: crypto.webcrypto,
    Date,
    Promise,
    setTimeout,
    clearTimeout
  });

  async function send(message) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No response from background listener")), 1000);
      messageListener(message, {}, (response) => {
        clearTimeout(timeout);
        resolve(response);
      });
    });
  }

  return { send, sentMessages, storage };
}

test("a manual scan clears temporary dismissals and always starts fresh", async () => {
  const harness = createHarness({
    dismissedIds: ["dismissed-video"],
    scanRecoveryCheckpoint: { seenIds: ["old-video"] },
    scanCompletedMarker: { headAnchorIds: ["recent-video"] },
    scanLiveResults: { active: true, candidates: [{ id: "stale-live-video" }] },
    scanControl: { active: false },
    scanState: { scanning: false }
  });

  const response = await harness.send({ type: "START_SCAN_REQUEST" });

  assert.equal(response.ok, true);
  assert.equal(response.mode, "fresh");
  assert.deepEqual(harness.storage.dismissedIds, []);
  assert.equal(harness.storage.scanRecoveryCheckpoint, null);
  assert.equal(harness.storage.scanCompletedMarker, null);
  assert.equal(harness.storage.scanLiveResults, null);
  assert.equal(harness.storage.scanControl.mode, "fresh");
  assert.equal(harness.sentMessages.at(-1).message.type, "START_SCAN");
  assert.equal(harness.sentMessages.at(-1).message.mode, "fresh");
});

test("clicking Scan during an active scan does not reset its progress", async () => {
  const checkpoint = { seenIds: ["in-progress-video"] };
  const harness = createHarness({
    dismissedIds: ["hidden-during-this-scan"],
    scanRecoveryCheckpoint: checkpoint,
    scanControl: { active: true, tabId: 7, sessionId: "active-session" }
  });

  const response = await harness.send({ type: "START_SCAN_REQUEST" });

  assert.equal(response.ok, true);
  assert.equal(response.alreadyRunning, true);
  assert.deepEqual(harness.storage.dismissedIds, ["hidden-during-this-scan"]);
  assert.deepEqual(harness.storage.scanRecoveryCheckpoint, checkpoint);
  assert.equal(harness.sentMessages.at(-1).message.type, "SCAN_PULSE");
});
