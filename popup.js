const $ = (selector) => document.querySelector(selector);
const scanButtons = document.querySelectorAll("[data-scan-mode]");
const stopButton = $("#stop");
const focusHistoryButton = $("#focusHistory");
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
    waitingForHistoryTab: "statusWaitingHistory",
    stopping: "statusStopping",
    saving: "statusSaving",
    completed: "statusCompleted",
    synced: "statusSynced",
    stopped: "statusStopped",
    stalled: "statusStalled",
    limited: "statusLimited",
    progressUnavailable: "statusProgressUnavailable",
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
  const busy = Boolean(scanState.scanning);
  const status = statusText(scanState, lastScanAt);
  statusBox.textContent = !busy && scanState.membersOnly > 0
    ? `${status} ${AppI18n.t("membersOnlyNotice", { count: scanState.membersOnly })}`
    : status;
  scanButtons.forEach((button) => button.classList.toggle("hidden", busy));
  focusHistoryButton.classList.toggle("hidden", !busy || scanState.phase !== "waitingForHistoryTab");
  stopButton.classList.toggle("hidden", !busy);
  stopButton.disabled = false;
  stopButton.textContent = AppI18n.t(["stopping", "saving"].includes(scanState.phase) ? "forceStop" : "stop");
}

for (const button of scanButtons) {
  button.addEventListener("click", async () => {
    scanButtons.forEach((item) => { item.disabled = true; });
    statusBox.textContent = AppI18n.t("statusOpening");
    const result = await chrome.runtime.sendMessage({ type: "START_SCAN_REQUEST", mode: button.dataset.scanMode })
      .catch(() => null);
    scanButtons.forEach((item) => { item.disabled = false; });
    await updateStatus();
    if (!result?.ok) statusBox.textContent = AppI18n.t("statusInterrupted");
  });
}

focusHistoryButton.addEventListener("click", async () => {
  focusHistoryButton.disabled = true;
  const result = await chrome.runtime.sendMessage({ type: "FOCUS_HISTORY_REQUEST" }).catch(() => null);
  focusHistoryButton.disabled = false;
  if (!result?.ok) statusBox.textContent = AppI18n.t("focusHistoryFailed");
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
