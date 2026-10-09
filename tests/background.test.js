const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createHarness(initialStorage = {}, options = {}) {
  const storage = structuredClone(initialStorage);
  const sentMessages = [];
  let messageListener;
  let alarmListener;
  let startupListener;
  const alarms = new Map();
  const reloads = [];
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
        },
        async clear() {
          for (const key of Object.keys(storage)) delete storage[key];
        }
      }
    },
    tabs: {
      async query() { return [historyTab]; },
      async create(values) { return { ...historyTab, ...values }; },
      async get() { return historyTab; },
      async reload(tabId) { reloads.push(tabId); },
      async update(tabId, values) {
        Object.assign(historyTab, values);
        return historyTab;
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        if (options.tabResponse) return options.tabResponse(message);
        return { ok: true };
      },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    alarms: {
      async create(name, values) { alarms.set(name, values); },
      async clear(name) { alarms.delete(name); },
      onAlarm: { addListener(listener) { alarmListener = listener; } }
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener(listener) { startupListener = listener; } },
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
    console,
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout
  });

  async function send(message, sender = {}) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No response from background listener")), 1000);
      messageListener(message, sender, (response) => {
        clearTimeout(timeout);
        resolve(response);
      });
    });
  }

  return { send, sentMessages, storage, alarms, reloads, historyTab,
    alarm: (name) => alarmListener({ name }), startup: () => startupListener() };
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

const activeControl = () => ({ active: true, tabId: 7, sessionId: "session", lastHeartbeatAt: Date.now(), recoveries: 0 });

test("Stop recovers an orphaned busy popup without an active controller", async () => {
  const harness = createHarness({ scanState: { scanning: true, phase: "saving" } });
  await harness.send({ type: "STOP_SCAN_REQUEST" });
  assert.equal(harness.storage.scanState.scanning, false);
});

test("Stop forces recovery when the content script is unavailable", async () => {
  const harness = createHarness({ scanControl: activeControl() }, { tabResponse: () => null });
  const result = await harness.send({ type: "STOP_SCAN_REQUEST" });
  assert.equal(result.forced, true);
  assert.equal(harness.storage.scanControl.active, false);
  assert.equal(harness.storage.scanState.scanning, false);
  assert.deepEqual(harness.reloads, [7]);
});

test("persistent Stop alarm finishes an acknowledged but stuck scan", async () => {
  const harness = createHarness({ scanControl: activeControl() }, { setTimeout: () => 1 });
  await harness.send({ type: "STOP_SCAN_REQUEST" });
  assert.ok(harness.alarms.has("youtube-unfinished-stop"));
  await harness.alarm("youtube-unfinished-stop");
  assert.equal(harness.storage.scanControl.active, false);
  assert.equal(harness.storage.scanState.phase, "stopped");
  assert.equal(harness.alarms.size, 0);
});

test("browser restart respects a persisted Stop request", async () => {
  const harness = createHarness({ scanControl: { ...activeControl(), stopRequestedAt: Date.now() } });
  await harness.startup();
  assert.equal(harness.storage.scanControl.active, false);
  assert.ok(!harness.sentMessages.some(({ message }) => message.type === "START_SCAN"));
});

test("reset clears extension data, reloads History, and rejects delayed writes", async () => {
  const harness = createHarness({ scanControl: activeControl(), videos: [{ id: "old" }],
    settings: { language: "vi" }, scanRecoveryCheckpoint: { seenIds: ["old"] }, lastScanAt: "old" });
  assert.equal((await harness.send({ type: "RESET_EXTENSION_REQUEST" })).ok, true);
  assert.deepEqual(harness.storage.videos, []);
  assert.equal(harness.storage.settings.language, "en");
  assert.equal(harness.storage.scanRecoveryCheckpoint, undefined);
  assert.equal(harness.storage.lastScanAt, undefined);
  assert.deepEqual(harness.reloads, [7]);
  const late = await harness.send({ type: "SCAN_STORE_REQUEST", sessionId: "session",
    values: { scanState: { scanning: true }, videos: [{ id: "late" }] } }, { tab: { id: 7 } });
  assert.equal(late.cancelled, true);
  assert.equal(harness.storage.scanState.scanning, false);
  assert.deepEqual(harness.storage.videos, []);
});

test("only the active session in the correct tab can persist scan data", async () => {
  const harness = createHarness({ scanControl: activeControl() });
  const message = { type: "SCAN_STORE_REQUEST", sessionId: "session", values: { videos: [{ id: "valid" }] } };
  assert.equal((await harness.send(message, { tab: { id: 99 } })).cancelled, true);
  assert.equal((await harness.send({ ...message, sessionId: "old" }, { tab: { id: 7 } })).cancelled, true);
  assert.equal((await harness.send({ ...message, values: { scanControl: activeControl() } }, { tab: { id: 7 } })).cancelled, true);
  assert.equal((await harness.send(message, { tab: { id: 7 } })).ok, true);
  assert.equal(harness.storage.videos[0].id, "valid");
});

test("a stale foreground tab is recovered and recovery retries are bounded", async () => {
  const harness = createHarness({ scanControl: { ...activeControl(), lastHeartbeatAt: 1 } });
  harness.historyTab.active = true;
  await harness.alarm("youtube-unfinished-watchdog");
  assert.equal(harness.storage.scanControl.recoveries, 1);
  harness.storage.scanControl.lastHeartbeatAt = 1;
  harness.storage.scanControl.recoveries = 3;
  await harness.alarm("youtube-unfinished-watchdog");
  assert.equal(harness.storage.scanControl.active, false);
});

test("concurrent manual starts create only one scan session", async () => {
  const harness = createHarness();
  await Promise.all([harness.send({ type: "START_SCAN_REQUEST" }), harness.send({ type: "START_SCAN_REQUEST" })]);
  assert.equal(harness.sentMessages.filter(({ message }) => message.type === "START_SCAN").length, 1);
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
