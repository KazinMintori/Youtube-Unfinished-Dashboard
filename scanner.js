(() => {
  if (window.__ytUnfinishedScannerLoaded) return;
  window.__ytUnfinishedScannerLoaded = true;

  const CARD_SELECTOR = [
    "ytd-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-rich-item-renderer",
    "yt-lockup-view-model",
    "ytd-compact-video-renderer"
  ].join(",");
  const CHECKPOINT_INTERVAL_MS = 4000;
  const LIVE_INTERVAL_MS = 1500;
  const MAX_SEEN_IDS = 50000;
  const ANCHOR_COUNT = 30;

  let scanning = false;
  let finalizing = false;
  let stopRequested = false;
  let sessionId = "";
  let mode = "fresh";
  let candidates = new Map();
  let seenIds = new Set();
  let baselineIds = new Set();
  let headAnchorIds = [];
  let cursorAnchorIds = [];
  let headOverlapFound = false;
  let checkpointWasCompleted = false;
  let targetScrollY = 0;
  let totalScanned = 0;
  let scrolls = 0;
  let noNewRounds = 0;
  let mutationEpoch = 0;
  let observer = null;
  let lastCheckpointAt = 0;
  let lastLiveAt = 0;
  let lastHeartbeatAt = 0;
  let liveRevision = 0;
  let liveDirty = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function videoInfoFromUrl(raw) {
    if (!raw) return null;
    try {
      const url = new URL(raw, location.origin);
      const watchId = url.searchParams.get("v");
      const shortId = url.pathname.match(/^\/shorts\/([^/?]+)/)?.[1];
      const id = watchId || shortId;
      if (!id) return null;
      return {
        id,
        url: shortId
          ? `https://www.youtube.com/shorts/${encodeURIComponent(id)}`
          : `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`
      };
    } catch {
      return null;
    }
  }

  function parseProgress(value, ratioAllowed = false) {
    const raw = String(value || "").trim().replace(",", ".");
    const number = Number.parseFloat(raw);
    if (!Number.isFinite(number)) return 0;
    const adjusted = ratioAllowed && !raw.includes("%") && number > 0 && number <= 1
      ? number * 100
      : number;
    return Math.max(0, Math.min(100, adjusted));
  }

  function progressFromCard(card) {
    const overlay = card.querySelector(
      "ytd-thumbnail-overlay-resume-playback-renderer, " +
      "yt-thumbnail-overlay-progress-bar-view-model, " +
      ".ytThumbnailOverlayProgressBarHost"
    );
    const nodes = Array.from(card.querySelectorAll(
      "ytd-thumbnail-overlay-resume-playback-renderer #progress, " +
      "yt-thumbnail-overlay-progress-bar-view-model #progress, " +
      "[role='progressbar'][class*='Thumbnail'], " +
      ".ytThumbnailOverlayProgressBarHostWatchedProgressBar, " +
      ".ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment, " +
      "[style*='--yt-thumbnail-overlay-progress-bar']"
    ));

    for (const node of [overlay, ...nodes].filter(Boolean)) {
      const values = [
        [node.getAttribute("aria-valuenow"), false],
        [node.getAttribute("value"), false],
        [node.style?.width, false],
        [node.style?.getPropertyValue("--yt-thumbnail-overlay-progress-bar"), true],
        [getComputedStyle(node).getPropertyValue("--yt-thumbnail-overlay-progress-bar"), true]
      ];
      for (const [value, ratio] of values) {
        const progress = parseProgress(value, ratio);
        if (progress > 0) return progress;
      }
    }

    const labelled = overlay?.querySelector("[aria-label]") || card.querySelector(
      "ytd-thumbnail-overlay-resume-playback-renderer[aria-label], " +
      "yt-thumbnail-overlay-progress-bar-view-model[aria-label], " +
      "[role='progressbar'][aria-label]"
    );
    const label = labelled?.getAttribute("aria-label") || overlay?.getAttribute("aria-label") || "";
    const match = label.match(/(\d{1,3}(?:[.,]\d+)?)\s*%/);
    if (match) return parseProgress(match[1]);

    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      for (const parent of [node.parentElement, node.parentElement?.parentElement].filter(Boolean)) {
        const parentRect = parent.getBoundingClientRect();
        if (rect.width > 0 && parentRect.width > rect.width && parentRect.width >= 80) {
          return parseProgress((rect.width / parentRect.width) * 100);
        }
      }
      const matrix = getComputedStyle(node).transform?.match(/^matrix\(([^)]+)\)$/);
      if (matrix) {
        const scaleX = Number.parseFloat(matrix[1].split(",")[0]);
        if (Number.isFinite(scaleX) && scaleX > 0 && scaleX <= 1) return scaleX * 100;
      }
    }

    const watched = [overlay, ...card.querySelectorAll("ytd-thumbnail-overlay-playback-status-renderer")]
      .filter(Boolean)
      .some((node) => /^(watched|đã xem|visto|視聴済み)$/i.test((node.textContent || "").trim()));
    return watched ? 100 : 0;
  }

  function readCard(card) {
    const links = Array.from(card.querySelectorAll("a[href*='/watch?v='], a[href*='/shorts/']"));
    const titleLink = links.find((link) =>
      link.matches("#video-title, #video-title-link, h3 a, .yt-lockup-metadata-view-model__title")
    ) || links[0];
    const info = videoInfoFromUrl(titleLink?.href || titleLink?.getAttribute("href"));
    if (!info) return null;

    const titleElement = card.querySelector(
      "#video-title, #video-title-link, h3 a, .yt-lockup-metadata-view-model__title"
    ) || titleLink;
    const channelLink = card.querySelector(
      "ytd-channel-name a, #channel-name a, " +
      ".yt-content-metadata-view-model__metadata-row:first-child a, [class*='byline'] a"
    );
    const image = card.querySelector(
      "img.yt-core-image, img#img, ytd-thumbnail img, yt-thumbnail-view-model img, img"
    );
    let progress = 0;
    try { progress = Math.round(progressFromCard(card) * 10) / 10; } catch {}

    return {
      ...info,
      title: (
        titleElement?.getAttribute("title") ||
        titleElement?.getAttribute("aria-label") ||
        titleElement?.textContent || ""
      ).trim(),
      channel: (channelLink?.textContent || "").trim(),
      thumbnail: image?.currentSrc || image?.src || `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg`,
      progress,
      discoveredAt: new Date().toISOString()
    };
  }

  function compactVideo(video) {
    return {
      id: video.id,
      title: video.title,
      url: video.url,
      channel: video.channel,
      thumbnail: video.thumbnail,
      progress: video.progress,
      discoveredAt: video.discoveredAt
    };
  }

  function collectVisible() {
    let added = 0;
    const visibleIds = [];
    document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
      let video;
      try { video = readCard(card); } catch { return; }
      if (!video) return;
      visibleIds.push(video.id);
      if (headAnchorIds.length < ANCHOR_COUNT && !headAnchorIds.includes(video.id)) {
        headAnchorIds.push(video.id);
      }
      if (baselineIds.has(video.id)) headOverlapFound = true;
      if (!seenIds.has(video.id)) {
        seenIds.add(video.id);
        totalScanned += 1;
        added += 1;
      }
      if (video.progress <= 0) return;
      const compact = compactVideo(video);
      const previous = candidates.get(video.id);
      if (!previous || compact.progress > previous.progress || (!previous.title && compact.title)) {
        candidates.set(video.id, compact);
        liveDirty = true;
      }
    });
    cursorAnchorIds = visibleIds.slice(-ANCHOR_COUNT);
    return added;
  }

  function mergeResults(existing, current, min, max, dismissedIds = [], observedIds = []) {
    const dismissed = new Set(dismissedIds);
    const merged = new Map(
      existing.filter((video) => !dismissed.has(video.id)).map((video) => [video.id, video])
    );
    // Remove the stale snapshot for every card inspected in this scan. Only
    // videos that still satisfy the unfinished range are added back below.
    // Unseen history remains untouched when a scan stops partway through.
    for (const id of observedIds) merged.delete(id);
    current
      .filter((video) => video.progress >= min && video.progress <= max && !dismissed.has(video.id))
      .forEach((video) => merged.set(video.id, video));
    return Array.from(merged.values());
  }

  function finalizeResults(existing, current, min, max, dismissedIds, reason, observedIds = []) {
    // Only a scan that reached the bottom is authoritative. Replacing its old
    // results removes videos that are now complete, while partial scans still
    // merge so stopping or an interruption cannot discard unseen history.
    const baseline = reason === "completed" ? [] : existing;
    return mergeResults(baseline, current, min, max, dismissedIds, observedIds);
  }

  function buildCheckpoint() {
    return {
      hidden: true,
      resumable: true,
      sessionId,
      savedAt: new Date().toISOString(),
      targetScrollY: document.scrollingElement?.scrollTop || window.scrollY,
      totalScanned,
      scrolls,
      headAnchorIds: headAnchorIds.slice(0, ANCHOR_COUNT),
      cursorAnchorIds: cursorAnchorIds.slice(-ANCHOR_COUNT),
      candidates: Array.from(candidates.values()),
      seenIds: Array.from(seenIds).slice(-MAX_SEEN_IDS)
    };
  }

  async function publishLive(force = false) {
    if (!force && (!liveDirty || Date.now() - lastLiveAt < LIVE_INTERVAL_MS)) return;
    const {
      videos: existing = [],
      settings = {},
      dismissedIds = []
    } = await chrome.storage.local.get(["videos", "settings", "dismissedIds"]);
    const min = Number(settings.minProgress) || 1;
    const max = Number(settings.maxProgress) || 97;
    const current = Array.from(candidates.values());
    const durableVideos = mergeResults(existing, current, min, max, dismissedIds, seenIds);
    const dismissed = new Set(dismissedIds);
    const visibleCandidates = current.filter((video) =>
      video.progress >= min && video.progress <= max && !dismissed.has(video.id)
    );
    const nextRevision = liveRevision + 1;
    await chrome.storage.local.set({
      videos: durableVideos,
      scanLiveResults: {
        active: true,
        sessionId,
        revision: nextRevision,
        candidates: visibleCandidates,
        updatedAt: new Date().toISOString()
      }
    });
    liveDirty = false;
    lastLiveAt = Date.now();
    liveRevision = nextRevision;
  }

  async function saveAutoCheckpoint(force = false) {
    if (!force && Date.now() - lastCheckpointAt < CHECKPOINT_INTERVAL_MS) return;
    lastCheckpointAt = Date.now();
    const checkpoint = buildCheckpoint();
    try {
      await chrome.storage.local.set({ scanRecoveryCheckpoint: checkpoint });
    } catch {
      checkpoint.seenIds = cursorAnchorIds.slice(-ANCHOR_COUNT);
      await chrome.storage.local.set({ scanRecoveryCheckpoint: checkpoint });
    }
  }

  async function report(extra = {}) {
    const { videos = [] } = await chrome.storage.local.get("videos");
    const state = {
      scanning: true,
      phase: document.hidden ? "scanningInBackground" : "scanning",
      scanned: totalScanned,
      unfinished: Array.isArray(videos) ? videos.length : 0,
      scrolls,
      tabHidden: document.hidden,
      updatedAt: new Date().toISOString(),
      ...extra
    };
    await chrome.storage.local.set({ scanState: state });
    if (Date.now() - lastHeartbeatAt > 4000) {
      lastHeartbeatAt = Date.now();
      chrome.runtime.sendMessage({ type: "SCAN_HEARTBEAT", sessionId }).catch(() => {});
    }
  }

  function loadingVisible() {
    return Array.from(document.querySelectorAll(
      "ytd-continuation-item-renderer tp-yt-paper-spinner[active], " +
      "ytd-continuation-item-renderer #spinner[active], yt-loading-spinner"
    )).some((node) => node.getBoundingClientRect().height > 0);
  }

  async function waitForMutation(epoch, timeoutMs = 2400) {
    const started = Date.now();
    while (!stopRequested && mutationEpoch === epoch && Date.now() - started < timeoutMs) {
      await sleep(document.hidden ? 500 : 200);
    }
    if (!stopRequested) await sleep(200);
  }

  async function pushScroll(recovery = false) {
    if (stopRequested) return;
    const root = document.scrollingElement || document.documentElement;
    const cards = document.querySelectorAll(CARD_SELECTOR);
    const lastCard = cards[cards.length - 1];
    if (recovery) {
      root.scrollBy({ top: -Math.min(500, window.innerHeight / 2), behavior: "auto" });
      await sleep(150);
      if (stopRequested) return;
      lastCard?.scrollIntoView({ block: "end", behavior: "auto" });
      root.scrollBy({ top: Math.max(900, window.innerHeight), behavior: "auto" });
    } else {
      lastCard?.scrollIntoView({ block: "end", behavior: "auto" });
      root.scrollTo({ top: root.scrollHeight, behavior: "auto" });
    }
    window.dispatchEvent(new Event("scroll"));
  }

  async function syncStopSignal() {
    try {
      const { scanControl } = await chrome.storage.local.get("scanControl");
      if (scanControl?.stopRequestedAt) stopRequested = true;
    } catch {}
    return stopRequested;
  }

  async function waitForNetwork() {
    while (!stopRequested && navigator.onLine === false) {
      await publishLive(true).catch(() => {});
      await saveAutoCheckpoint(true).catch(() => {});
      await report({ phase: "waitingForNetwork" }).catch(() => {});
      await sleep(2000);
    }
  }

  async function hydrateCheckpoint() {
    const { scanRecoveryCheckpoint, scanCompletedMarker } = await chrome.storage.local.get([
      "scanRecoveryCheckpoint",
      "scanCompletedMarker"
    ]);
    if (mode === "headOnly" && scanCompletedMarker?.headAnchorIds?.length) {
      checkpointWasCompleted = true;
      baselineIds = new Set(scanCompletedMarker.headAnchorIds);
      return true;
    }
    if (!scanRecoveryCheckpoint) return false;
    checkpointWasCompleted = false;
    targetScrollY = Number(scanRecoveryCheckpoint.targetScrollY) || 0;
    candidates = new Map((scanRecoveryCheckpoint.candidates || []).map((video) => [video.id, video]));
    seenIds = new Set(scanRecoveryCheckpoint.seenIds || []);
    baselineIds = new Set([
      ...(scanRecoveryCheckpoint.headAnchorIds || []),
      ...(scanRecoveryCheckpoint.seenIds || [])
    ]);
    totalScanned = Math.max(Number(scanRecoveryCheckpoint.totalScanned) || 0, seenIds.size);
    return true;
  }

  async function finalize(reason) {
    if (finalizing) return;
    finalizing = true;
    scanning = false;
    observer?.disconnect();
    observer = null;
    collectVisible();
    await publishLive(true);
    const saveStartedAt = Date.now();
    await chrome.storage.local.set({
      scanState: {
        scanning: true,
        phase: "saving",
        scanned: totalScanned,
        scrolls,
        updatedAt: new Date().toISOString()
      }
    });

    const {
      settings = {},
      videos: existing = [],
      dismissedIds = [],
      scanRecoveryCheckpoint: previousRecovery = null,
      scanCompletedMarker: previousMarker = null
    } = await chrome.storage.local.get([
      "settings",
      "videos",
      "dismissedIds",
      "scanRecoveryCheckpoint",
      "scanCompletedMarker"
    ]);
    const min = Number(settings.minProgress) || 1;
    const max = Number(settings.maxProgress) || 97;
    const progressReadFailed = totalScanned > 0 && candidates.size === 0;
    let finalVideos = finalizeResults(
      existing,
      Array.from(candidates.values()),
      min,
      max,
      dismissedIds,
      reason,
      seenIds
    );
    finalVideos.sort((a, b) => (b.discoveredAt || "").localeCompare(a.discoveredAt || ""));
    const completed = reason === "completed" || reason === "synced";
    const recoveryCheckpoint = completed
      ? null
      : (reason === "noHistoryAccess" && totalScanned === 0 && previousRecovery
        ? previousRecovery
        : buildCheckpoint());
    const markerAnchors = headAnchorIds.length
      ? headAnchorIds.slice(0, ANCHOR_COUNT)
      : (previousMarker?.headAnchorIds || []);
    const completedMarker = completed
      ? {
        hidden: true,
        completedAt: new Date().toISOString(),
        headAnchorIds: markerAnchors
      }
      : previousMarker;

    await chrome.storage.local.set({
      videos: finalVideos,
      scanRecoveryCheckpoint: recoveryCheckpoint,
      scanCompletedMarker: completedMarker,
      scanLiveResults: {
        active: false,
        sessionId,
        revision: liveRevision,
        candidates: [],
        updatedAt: new Date().toISOString()
      },
      scanState: {
        scanning: false,
        phase: reason,
        reason,
        scanned: totalScanned,
        unfinished: finalVideos.length,
        scrolls,
        progressReadFailed,
        saveDurationMs: Date.now() - saveStartedAt,
        updatedAt: new Date().toISOString()
      },
      lastScanAt: new Date().toISOString()
    });
    finalizing = false;
    chrome.runtime.sendMessage({
      type: "SCAN_FINISHED",
      sessionId,
      reason,
      details: {
        scanned: totalScanned,
        unfinished: finalVideos.length,
        saveDurationMs: Date.now() - saveStartedAt
      }
    }).catch(() => {});
  }

  async function handleFatal(error) {
    scanning = false;
    finalizing = false;
    observer?.disconnect();
    observer = null;
    const message = String(error?.message || error || "scannerError").slice(0, 300);
    try {
      const {
        settings = {},
        videos: existing = [],
        dismissedIds = []
      } = await chrome.storage.local.get(["settings", "videos", "dismissedIds"]);
      const min = Number(settings.minProgress) || 1;
      const max = Number(settings.maxProgress) || 97;
      const merged = mergeResults(
        existing,
        Array.from(candidates.values()),
        min,
        max,
        dismissedIds,
        seenIds
      );
      await chrome.storage.local.set({
        videos: merged,
        scanRecoveryCheckpoint: buildCheckpoint(),
        scanLiveResults: { active: false, sessionId, candidates: [] },
        scanState: {
          scanning: false,
          phase: "interrupted",
          reason: "interrupted",
          error: message,
          scanned: totalScanned,
          unfinished: merged.length,
          updatedAt: new Date().toISOString()
        }
      });
    } catch {}
    chrome.runtime.sendMessage({
      type: "SCAN_FINISHED",
      sessionId,
      reason: "interrupted",
      details: { error: message, scanned: totalScanned }
    }).catch(() => {});
  }

  async function startScan(newSessionId, requestedMode) {
    if (scanning || finalizing) return;
    if (location.pathname !== "/feed/history") throw new Error("notHistoryPage");
    scanning = true;
    stopRequested = false;
    sessionId = newSessionId;
    mode = requestedMode || "fresh";
    candidates = new Map();
    seenIds = new Set();
    baselineIds = new Set();
    headAnchorIds = [];
    cursorAnchorIds = [];
    headOverlapFound = false;
    checkpointWasCompleted = false;
    targetScrollY = 0;
    totalScanned = 0;
    scrolls = 0;
    noNewRounds = 0;
    mutationEpoch = 0;
    lastCheckpointAt = 0;
    lastLiveAt = 0;
    lastHeartbeatAt = 0;
    liveRevision = 0;
    liveDirty = true;

    const hasCheckpoint = mode !== "fresh" && await hydrateCheckpoint();
    const root = document.scrollingElement || document.documentElement;
    root.scrollTo({ top: 0, behavior: "auto" });
    await sleep(400);
    observer = new MutationObserver(() => { mutationEpoch += 1; });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    await waitForNetwork();
    await report({ phase: hasCheckpoint ? "syncingLatest" : "starting" });
    await publishLive(true);

    for (let attempt = 0; attempt < 20 && !stopRequested; attempt += 1) {
      collectVisible();
      if (document.querySelector(CARD_SELECTOR)) break;
      await sleep(750);
    }
    if (stopRequested) {
      await finalize("stopped");
      return;
    }
    if (!document.querySelector(CARD_SELECTOR)) {
      await finalize("noHistoryAccess");
      return;
    }
    await publishLive(true);

    if (hasCheckpoint && headOverlapFound && checkpointWasCompleted) {
      await finalize("synced");
      return;
    }
    if (hasCheckpoint && headOverlapFound && !checkpointWasCompleted && targetScrollY > root.scrollTop) {
      root.scrollTo({ top: targetScrollY, behavior: "auto" });
      await sleep(400);
      collectVisible();
    }

    while (!stopRequested) {
      await waitForNetwork();
      if (await syncStopSignal()) break;
      if (location.pathname !== "/feed/history") {
        await finalize("pageChanged");
        return;
      }

      const beforeEpoch = mutationEpoch;
      const beforeY = root.scrollTop;
      const beforeHeight = root.scrollHeight;
      await pushScroll(noNewRounds >= 4);
      if (stopRequested) break;
      scrolls += 1;
      await waitForMutation(beforeEpoch);
      if (stopRequested) break;
      const added = collectVisible();
      await publishLive();

      if (hasCheckpoint && headOverlapFound && checkpointWasCompleted) {
        await finalize("synced");
        return;
      }
      if (hasCheckpoint && headOverlapFound && !checkpointWasCompleted &&
          targetScrollY > root.scrollTop && root.scrollHeight >= targetScrollY) {
        root.scrollTo({ top: targetScrollY, behavior: "auto" });
        await sleep(300);
        collectVisible();
      }

      const moved = root.scrollTop > beforeY + 4 || root.scrollHeight > beforeHeight;
      noNewRounds = added > 0 ? 0 : noNewRounds + 1;
      const atBottom = root.scrollTop + window.innerHeight >= root.scrollHeight - 12;
      const loading = loadingVisible();
      await report({
        phase: hasCheckpoint && !headOverlapFound ? "syncingLatest" : "scanning",
        moved,
        atBottom,
        loading
      });
      await saveAutoCheckpoint();

      if (noNewRounds >= 12 && atBottom && !loading) {
        await finalize("completed");
        return;
      }
      if (noNewRounds >= 36 && atBottom) {
        await finalize("stalled");
        return;
      }
    }
    if (stopRequested) await finalize("stopped");
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "START_SCAN") {
      startScan(message.sessionId, message.mode).catch(handleFatal);
      sendResponse({ ok: true });
    } else if (message?.type === "STOP_SCAN") {
      stopRequested = true;
      const root = document.scrollingElement || document.documentElement;
      root.scrollTo({ top: root.scrollTop, behavior: "auto" });
      sendResponse({ ok: true, scanning });
    } else if (message?.type === "SCAN_PULSE") {
      if (scanning) report({ pulse: true }).catch(handleFatal);
      sendResponse({ ok: true, scanning });
    } else if (message?.type === "WAKE_SCAN") {
      if (scanning) {
        report({ phase: "recovering" }).catch(handleFatal);
        chrome.runtime.sendMessage({ type: "SCAN_HEARTBEAT", sessionId }).catch(() => {});
      }
      sendResponse({ ok: true, scanning });
    }
    return true;
  });

  document.addEventListener("visibilitychange", () => {
    if (scanning) report().catch(handleFatal);
  });
  document.addEventListener("freeze", () => {
    if (scanning) {
      publishLive(true).catch(() => {});
      saveAutoCheckpoint(true).catch(() => {});
    }
  });
  document.addEventListener("resume", () => {
    if (scanning) report({ phase: "recovering" }).catch(handleFatal);
  });
  window.addEventListener("offline", () => {
    if (scanning) {
      publishLive(true).catch(() => {});
      saveAutoCheckpoint(true).catch(() => {});
      report({ phase: "waitingForNetwork" }).catch(() => {});
    }
  });
  window.addEventListener("online", () => {
    if (scanning) report({ phase: "recovering" }).catch(handleFatal);
  });

  if (window.__YT_UNFINISHED_ENABLE_TEST_HOOKS__) {
    window.__YT_UNFINISHED_TEST_HOOKS__ = { mergeResults, finalizeResults, compactVideo };
  }
})();
