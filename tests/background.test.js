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
  let updatedListener;
  let activatedListener;
  let removedListener;
  const powerCalls = [];
  const updates = [];
  const badge = {};
  const errors = [];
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
    power: {
      requestKeepAwake(level) { powerCalls.push(level); },
      releaseKeepAwake() { powerCalls.push("release"); }
    },
    action: {
      async setBadgeBackgroundColor(value) { badge.color = value.color; },
      async setBadgeText(value) { badge.text = value.text; },
      async setTitle(value) { badge.title = value.title; }
    },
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
      async reload(tabId) {
        reloads.push(tabId);
        if (options.reloadError) throw new Error(options.reloadError);
      },
      async update(tabId, values) {
        updates.push({ tabId, ...values });
        Object.assign(historyTab, values);
        return historyTab;
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        if (options.tabResponse) return options.tabResponse(message);
        return { ok: true };
      },
      onUpdated: { addListener(listener) { updatedListener = listener; } },
      onActivated: { addListener(listener) { activatedListener = listener; } },
      onRemoved: { addListener(listener) { removedListener = listener; } }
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
    console: { error(error) { errors.push(String(error)); } },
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

  return { send, sentMessages, storage, alarms, reloads, historyTab, powerCalls, updates, badge, errors,
    updated: (change) => updatedListener(7, change, historyTab),
    activated: (tabId) => activatedListener({ tabId }), removed: () => removedListener(7),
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

test("a recent scan refreshes a reused History tab before starting", async () => {
  const marker = { headAnchorIds: ["from-a-full-scan"] };
  const harness = createHarness({ scanCompletedMarker: marker });
  const response = await harness.send({ type: "START_SCAN_REQUEST", mode: "recent" });
  assert.equal(response.mode, "recent");
  assert.deepEqual(harness.reloads, [7]);
  assert.equal(harness.sentMessages.length, 0);
  assert.deepEqual(harness.storage.scanCompletedMarker, marker);
  await harness.updated({ status: "complete" });
  assert.equal(harness.sentMessages.at(-1).message.mode, "recent");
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

test("dismissals from two dashboards survive an in-flight scan batch", async () => {
  const first = { id: "first" };
  const second = { id: "second" };
  const newlyFound = { id: "new" };
  const harness = createHarness({
    videos: [first, second],
    scanControl: activeControl(),
    scanState: { scanning: true, phase: "scanning", scanned: 2, unfinished: 2 }
  });

  const results = await Promise.all([
    harness.send({ type: "DISMISS_VIDEO_REQUEST", videoId: first.id }),
    harness.send({ type: "SCAN_STORE_REQUEST", sessionId: "session", values: {
      videos: [first, second, newlyFound],
      scanState: { scanning: true, phase: "saving", scanned: 3, unfinished: 3 }
    } }, { tab: { id: 7 } }),
    harness.send({ type: "DISMISS_VIDEO_REQUEST", videoId: second.id })
  ]);

  assert.ok(results.every((result) => result.ok));
  assert.equal(results[1].unfinished, 2);
  assert.deepEqual(harness.storage.videos, [newlyFound]);
  assert.deepEqual(harness.storage.dismissedIds, [first.id, second.id]);
  assert.equal(harness.storage.scanState.phase, "saving");
  assert.equal(harness.storage.scanState.scanned, 3);
  assert.equal(harness.storage.scanState.unfinished, 1);
});

test("committing a terminal scan releases protection without a separate finish message", async () => {
  const harness = createHarness({ scanControl: activeControl() });
  const response = await harness.send({ type: "SCAN_STORE_REQUEST", sessionId: "session", values: {
    videos: [{ id: "saved", membersOnly: true }],
    scanState: { scanning: false, phase: "completed", reason: "completed", unfinished: 1 },
    scanLiveResults: { active: false, candidates: [] }
  } }, { tab: { id: 7 } });

  assert.ok(response.ok);
  assert.equal(harness.storage.scanControl.active, false);
  assert.equal(harness.storage.scanState.phase, "completed");
  assert.equal(harness.storage.scanState.membersOnly, 1);
  assert.equal(harness.storage.videos[0].id, "saved");
  assert.equal(harness.badge.text, "");
  assert.equal(harness.powerCalls.at(-1), "release");
  assert.equal(harness.historyTab.autoDiscardable, true);
  assert.equal(harness.alarms.size, 0);
});

test("restoring a backup adds only missing entries and keeps current watch progress", async () => {
  const existing = { id: "current0001", title: "Current", progress: 72 };
  const newVideo = { id: "recovered01", title: "Recovered", url: "javascript:bad", progress: 42, membersOnly: true };
  const dismissed = { id: "dismissed01", title: "Dismissed", progress: 30 };
  const harness = createHarness({ videos: [existing], dismissedIds: [dismissed.id] });
  const request = { type: "RESTORE_VIDEOS_REQUEST", backup: {
    format: "youtube-unfinished-dashboard", version: 1,
    videos: [{ ...existing, progress: 25 }, newVideo, dismissed]
  } };
  const result = await harness.send(request);
  assert.equal(result.restored, 1);
  assert.equal(harness.storage.videos.length, 2);
  assert.deepEqual(harness.storage.videos[0], existing);
  assert.equal(harness.storage.videos[1].url, "https://www.youtube.com/watch?v=recovered01");
  assert.equal(harness.storage.videos[1].membersOnly, true);
  assert.equal(harness.storage.scanState.membersOnly, 1);
  assert.equal(harness.storage.scanState.unfinished, 2);
  assert.equal((await harness.send(request)).restored, 0);
});

test("an invalid backup leaves storage untouched and a scan blocks restore", async () => {
  const harness = createHarness({ videos: [] });
  const request = { type: "RESTORE_VIDEOS_REQUEST", backup: {
    format: "youtube-unfinished-dashboard", version: 1,
    videos: [{ id: "recovered01", title: "Recovered", progress: 42 }, { id: "invalid" }]
  } };
  assert.equal((await harness.send(request)).ok, false);
  assert.deepEqual(harness.storage.videos, []);
  await harness.send({ type: "START_SCAN_REQUEST" });
  assert.equal((await harness.send(request)).error, "scanActive");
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
  assert.equal(harness.storage.scanState.phase, "interrupted");
  assert.equal(harness.storage.scanState.error, "scannerUnavailable");
});

test("concurrent manual starts create only one scan session", async () => {
  const harness = createHarness();
  await Promise.all([harness.send({ type: "START_SCAN_REQUEST" }), harness.send({ type: "START_SCAN_REQUEST" })]);
  assert.equal(harness.sentMessages.filter(({ message }) => message.type === "START_SCAN").length, 1);
});

test("a failed History reload does not leave the popup scanning", async () => {
  const harness = createHarness({}, { tabResponse: () => null, reloadError: "Tab was closed" });
  const response = await harness.send({ type: "START_SCAN_REQUEST" });
  assert.equal(response.ok, false);
  assert.equal(harness.storage.scanControl.active, false);
  assert.equal(harness.storage.scanState.scanning, false);
  assert.equal(harness.storage.scanState.error, "scannerUnavailable");
  assert.equal(harness.badge.text, "");
  assert.equal(harness.alarms.size, 0);
  assert.equal(harness.historyTab.autoDiscardable, true);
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
  assert.equal(harness.storage.scanControl.sessionId, "active-session");
  assert.deepEqual(harness.sentMessages, []);
});

test("active scan is marked, protected, and stays protected when switching away", async () => {
  const harness = createHarness();
  await harness.send({ type: "START_SCAN_REQUEST" });
  assert.equal(harness.badge.text, "SCAN");
  assert.equal(harness.powerCalls.at(-1), "system");
  assert.equal(harness.historyTab.autoDiscardable, false);
  await harness.activated(99);
  assert.equal(harness.historyTab.autoDiscardable, false);
  assert.equal(harness.storage.scanControl.active, true);
  assert.ok(harness.updates.every(update => update.active !== true));
  await harness.updated({ autoDiscardable: true });
  assert.equal(harness.updates.at(-1).autoDiscardable, false);
});

test("idle worker starts with no scan mark or keep-awake request", async () => {
  const harness = createHarness();
  await harness.send({ type: "SCANNER_READY" });
  assert.equal(harness.badge.text, "");
  assert.equal(harness.powerCalls.at(-1), "release");
  assert.deepEqual(harness.errors, []);
});

test("worker restart restores protection without restarting the content loop", async () => {
  const harness = createHarness({ scanControl: activeControl() });
  await harness.activated(99);
  assert.equal(harness.badge.text, "SCAN");
  assert.equal(harness.powerCalls.at(-1), "system");
  assert.equal(harness.historyTab.autoDiscardable, false);
  assert.ok(!harness.sentMessages.some(({ message }) => message.type === "START_SCAN"));
});

test("frozen scans recover from checkpoints without activating the tab", async () => {
  const harness = createHarness({ scanControl: activeControl(), scanRecoveryCheckpoint: { seenIds: ["abc"] } });
  harness.historyTab.active = false;
  harness.historyTab.frozen = true;
  await harness.updated({ frozen: true });
  assert.equal(harness.storage.scanState.phase, "pausedByBrowser");
  assert.deepEqual(harness.reloads, []);

  await harness.alarm("youtube-unfinished-watchdog");
  assert.equal(harness.storage.scanControl.mode, "continue");
  assert.equal(harness.storage.scanControl.recoveries, 1);
  assert.notEqual(harness.storage.scanControl.sessionId, "session");
  assert.deepEqual(harness.reloads, [7]);
  await harness.send({ type: "SCAN_FINISHED", sessionId: "session", reason: "completed" }, { tab: { id: 7 } });
  assert.equal(harness.storage.scanControl.active, true);
  assert.ok(harness.updates.every(update => update.active !== true));
});

test("recovering a recent scan keeps its limited scope", async () => {
  const harness = createHarness({ scanControl: { ...activeControl(), mode: "recent" },
    scanRecoveryCheckpoint: { seenIds: ["older-video"] } });
  harness.historyTab.frozen = true;
  await harness.alarm("youtube-unfinished-watchdog");
  assert.equal(harness.storage.scanControl.mode, "recent");
  assert.deepEqual(harness.reloads, [7]);
});

test("recovery attempts reset only when the current scan moves past its stored high-water mark", async () => {
  const harness = createHarness({
    scanControl: { ...activeControl(), lastProgressScanned: 5, recoveries: 2 },
    scanState: { scanning: true, scanned: 10 }
  });
  harness.historyTab.frozen = true;
  await harness.alarm("youtube-unfinished-watchdog");
  const sessionId = harness.storage.scanControl.sessionId;
  assert.equal(harness.storage.scanControl.lastProgressScanned, 10);
  assert.equal(harness.storage.scanControl.recoveries, 3);
  const heartbeat = (scanned, owner = sessionId) => harness.send({ type: "SCAN_HEARTBEAT", sessionId: owner,
    scanned }, { tab: { id: 7 } });

  await heartbeat(11, "session");
  await heartbeat(5);
  await heartbeat(10);
  assert.equal(harness.storage.scanControl.recoveries, 3);
  await heartbeat(11);
  assert.equal(harness.storage.scanControl.lastProgressScanned, 11);
  assert.equal(harness.storage.scanControl.recoveries, 0);
});

test("an exhausted hidden scan waits for natural History activation before attempting another reload", async () => {
  const checkpoint = { seenIds: ["abc"] };
  const harness = createHarness({ scanControl: { ...activeControl(), recoveries: 3, lastHeartbeatAt: 1 },
    scanRecoveryCheckpoint: checkpoint });
  harness.historyTab.active = false;
  await harness.alarm("youtube-unfinished-watchdog");
  assert.equal(harness.storage.scanControl.active, true);
  assert.equal(harness.storage.scanControl.waitingForActivation, true);
  assert.equal(harness.storage.scanState.phase, "waitingForHistoryTab");
  assert.equal(harness.badge.text, "WAIT");
  assert.equal(harness.powerCalls.at(-1), "release");

  await harness.activated(99);
  await harness.alarm("youtube-unfinished-watchdog");
  assert.deepEqual(harness.reloads, []);
  harness.historyTab.active = true;
  await harness.activated(7);
  assert.deepEqual(harness.reloads, [7]);
  assert.equal(harness.storage.scanControl.waitingForActivation, false);
  assert.equal(harness.storage.scanControl.recoveries, 1);
  assert.equal(harness.storage.scanControl.mode, "continue");
  assert.deepEqual(harness.storage.scanRecoveryCheckpoint, checkpoint);
  assert.equal(harness.badge.text, "SCAN");
});

test("a restarted worker restores the waiting badge and does not reload a parked hidden scan", async () => {
  const control = { ...activeControl(), lastHeartbeatAt: 1 };
  const harness = createHarness({ scanControl: control,
    scanState: { scanning: true, phase: "waitingForHistoryTab", scanned: 8 } });
  harness.historyTab.active = false;
  await harness.alarm("youtube-unfinished-watchdog");

  assert.equal(harness.badge.text, "WAIT");
  assert.equal(harness.powerCalls.at(-1), "release");
  assert.deepEqual(harness.storage.scanControl, control);
  assert.deepEqual(harness.reloads, []);
  assert.deepEqual(harness.sentMessages, []);
});

for (const ending of ["completed", "reset", "closed", "navigation", "forcedStop"]) {
  test(`protection is released after ${ending}`, async () => {
    const harness = createHarness({}, { tabResponse: () => null });
    await harness.send({ type: "START_SCAN_REQUEST" });
    const sessionId = harness.storage.scanControl.sessionId;
    if (ending === "completed") await harness.send({ type: "SCAN_FINISHED", sessionId, reason: "completed" }, { tab: { id: 7 } });
    else if (ending === "reset") await harness.send({ type: "RESET_EXTENSION_REQUEST" });
    else if (ending === "closed") await harness.removed();
    else if (ending === "navigation") await harness.updated({ url: "https://www.youtube.com/watch?v=other" });
    else await harness.send({ type: "STOP_SCAN_REQUEST" });
    assert.equal(harness.badge.text, "");
    assert.equal(harness.powerCalls.at(-1), "release");
    assert.equal(harness.historyTab.autoDiscardable, true);
  });
}

test("background pacing never blocks Stop and rejects a revoked session", async () => {
  const timers = [];
  const harness = createHarness({ scanControl: activeControl() }, {
    setTimeout(callback) { timers.push(callback); return timers.length; }, tabResponse: () => null
  });
  const waiting = harness.send({ type: "SCAN_WAIT_REQUEST", sessionId: "session", delayMs: 2000 }, { tab: { id: 7 } });
  await new Promise(setImmediate);
  assert.equal(timers.length, 1);
  await harness.send({ type: "STOP_SCAN_REQUEST" });
  assert.equal(harness.storage.scanControl.active, false);
  timers[0]();
  assert.equal((await waiting).cancelled, true);
});
