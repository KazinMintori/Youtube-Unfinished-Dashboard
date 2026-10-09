const $ = (selector) => document.querySelector(selector);
const scanButton = $("#scan");
const stopButton = $("#stop");
const statusBox = $("#status");

function statusText(state, lastScanAt) {
  const t = AppI18n.t;
  const values = { scanned: state.scanned || 0, unfinished: state.unfinished || 0 };
  const phases = {
    openingHistory: "statusOpening",
    starting: "statusStarting",
    syncingLatest: "statusSyncing",
    scanning: "statusScanning",
    scanningInBackground: "statusBackground",
    recovering: "statusRecovering",
    pausedByBrowser: "statusPaused",
    waitingForNetwork: "statusWaitingNetwork",
    stopping: "statusStopping",
    saving: "statusSaving",
    completed: "statusCompleted",
    synced: "statusSynced",
    stopped: "statusStopped",
    stalled: "statusStalled",
    interrupted: "statusInterrupted",
    noHistoryAccess: "statusNoAccess",
    pageChanged: "statusPageChanged",
    tabClosed: "statusTabClosed"
  };
  if (phases[state.phase]) return t(phases[state.phase], values);
  return lastScanAt ? t("statusIdle", values) : t("ready");
}

async function updateStatus() {
  const { scanState = {}, lastScanAt } = await chrome.storage.local.get(["scanState", "lastScanAt"]);
  statusBox.textContent = statusText(scanState, lastScanAt);
  const busy = Boolean(scanState.scanning);
  scanButton.classList.toggle("hidden", busy);
  stopButton.classList.toggle("hidden", !busy);
  stopButton.disabled = false;
  stopButton.textContent = AppI18n.t(["stopping", "saving"].includes(scanState.phase) ? "forceStop" : "stop");
}

scanButton.addEventListener("click", async () => {
  scanButton.disabled = true;
  statusBox.textContent = AppI18n.t("statusOpening");
  const result = await chrome.runtime.sendMessage({ type: "START_SCAN_REQUEST" }).catch(() => null);
  if (!result?.ok) statusBox.textContent = AppI18n.t("statusInterrupted");
  scanButton.disabled = false;
  await updateStatus();
});

stopButton.addEventListener("click", async () => {
  stopButton.disabled = true;
  statusBox.textContent = AppI18n.t("statusStopping");
  await chrome.runtime.sendMessage({ type: "STOP_SCAN_REQUEST" }).catch(() => {});
  await updateStatus();
});

const resetButton = $("#reset");
const resetDialog = $("#resetDialog");
resetButton.addEventListener("click", () => resetDialog.showModal());
resetDialog.addEventListener("close", async () => {
  if (resetDialog.returnValue !== "reset") return;
  resetButton.disabled = true;
  statusBox.textContent = AppI18n.t("statusResetting");
  try {
    const result = await chrome.runtime.sendMessage({ type: "RESET_EXTENSION_REQUEST" });
    if (!result?.ok) throw new Error("resetFailed");
    await AppI18n.init();
    await updateStatus();
  } catch {
    statusBox.textContent = AppI18n.t("resetFailed");
  } finally {
    resetButton.disabled = false;
  }
});

$("#dashboardLink").addEventListener("click", (event) => {
  event.preventDefault();
  chrome.runtime.sendMessage({ type: "OPEN_DASHBOARD" });
});

$("[data-language-select]").addEventListener("change", async (event) => {
  await AppI18n.setLanguage(event.target.value);
  await updateStatus();
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.settings) AppI18n.init().then(updateStatus);
  else if (changes.scanState || changes.lastScanAt) updateStatus();
});

(async () => {
  await AppI18n.init();
  await updateStatus();
})();
