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
  // Restore the original scan cadence while retaining cancellation/protection.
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
  let cardCache = new WeakMap();
  let dirtyCards = new WeakSet();
  let revoked = false;
  let lastProgressAt = 0;
  let publishedCount = 0;
  let progressDetected = false;
  let writeQueue = Promise.resolve();
  let releaseScanLock = null;

  function releaseProtection() {
    releaseScanLock?.();
    releaseScanLock = null;
  }

  function acquireProtection() {
    releaseProtection();
    if (!navigator.locks?.request) return;
    const owner = sessionId;
    // Hold only our own lock while doing requested work. Never block YouTube's
    // locks, and never release this lock just because the user switches tabs.
    try {
      navigator.locks.request(`youtube-unfinished-scan:${owner}`, { ifAvailable: true }, async (lock) => {
        if (!lock || !scanning || revoked || stopRequested || sessionId !== owner) return;
        await new Promise((resolve) => { releaseScanLock = resolve; });
      }).catch(() => {});
    } catch {}
  }

  class ScanCancelled extends Error {}
  async function assertOwner() {
    const { scanControl } = await chrome.storage.local.get("scanControl");
    if (revoked || !scanControl?.active || scanControl.sessionId !== sessionId) throw new ScanCancelled();
  }
  function store(values) {
    const result = writeQueue.then(async () => {
      if (revoked) throw new ScanCancelled();
      const response = await chrome.runtime.sendMessage({ type: "SCAN_STORE_REQUEST", sessionId, values });
      if (response?.cancelled) throw new ScanCancelled();
      if (!response?.ok) throw new Error(response?.error || "storageWriteFailed");
    });
    writeQueue = result.catch(() => {});
    return result;
  }

  const sleep = async (ms) => {
    if (document.hidden && sessionId) {
      const response = await chrome.runtime.sendMessage({ type: "SCAN_WAIT_REQUEST", sessionId, delayMs: ms });
      if (!response?.ok) throw new ScanCancelled();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  };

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

    for (const node of [...nodes, overlay].filter(Boolean)) {
      const computed = getComputedStyle(node);
      const matrix = computed.transform?.match(/^matrix\(([^)]+)\)$/);
      const scaleX = matrix ? Number.parseFloat(matrix[1].split(",")[0]) : 1;
      const width = node !== overlay && node.style?.width?.endsWith("%") ? node.style.width : "";
      const values = [
        [node.getAttribute("aria-valuenow"), false],
        [node.getAttribute("value"), false],
        [width && Number.isFinite(scaleX) ? `${parseProgress(width) * scaleX}%` : "", false],
        [node.style?.getPropertyValue("--yt-thumbnail-overlay-progress-bar"), true],
        [computed.getPropertyValue("--yt-thumbnail-overlay-progress-bar"), true]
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

  async function collectVisible() {
    let added = 0;
    const visibleIds = [];
    let sliceStartedAt = Date.now();
    const history = document.querySelector("ytd-browse") || document;
    for (const card of history.querySelectorAll(CARD_SELECTOR)) {
      if (revoked) throw new ScanCancelled();
      // Cached cards need no DOM work. Yield only when actual processing has
      // occupied the main thread, not after every 40 historical cards.
      if (Date.now() - sliceStartedAt >= 12) {
        await sleep(0);
        sliceStartedAt = Date.now();
        if (stopRequested) break;
      }
      // Rich item wrappers contain the actual card; reading both is redundant.
      if (card.matches("ytd-rich-item-renderer") && card.querySelector(CARD_SELECTOR)) continue;
      let video;
      try {
        video = cardCache.get(card);
        if (!video || dirtyCards.has(card)) {
          video = readCard(card);
          if (video) cardCache.set(card, video);
          dirtyCards.delete(card);
        }
      } catch { continue; }
      if (!video) continue;
      visibleIds.push(video.id);
      if (headAnchorIds.length < ANCHOR_COUNT && !headAnchorIds.includes(video.id)) {
        headAnchorIds.push(video.id);
      }
      if (baselineIds.has(video.id)) headOverlapFound = true;
      if (!seenIds.has(video.id)) {
        seenIds.add(video.id);
        totalScanned += 1;
        added += 1;
        liveDirty = true;
      }
      if (video.progress > 0) progressDetected = true;
      if (video.progress <= 0 || video.progress >= 100) {
        if (candidates.delete(video.id)) liveDirty = true;
        continue;
      }
      const compact = compactVideo(video);
      const previous = candidates.get(video.id);
      if (!previous || compact.progress !== previous.progress || compact.title !== previous.title) {
        candidates.set(video.id, compact);
        liveDirty = true;
      }
    }
    if (added > 0) lastProgressAt = Date.now();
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
      candidateIds: Array.from(candidates.keys()),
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
    publishedCount = durableVideos.length;
    const nextRevision = liveRevision + 1;
    await store({
      videos: durableVideos,
      scanLiveResults: {
        active: true,
        sessionId,
        revision: nextRevision,
        // Videos and this revision are committed together; duplicating the
        // entire library here used to triple storage/serialization costs.
        candidates: [],
        updatedAt: new Date().toISOString()
      }
    });
    liveDirty = false;
    lastLiveAt = Date.now();
    liveRevision = nextRevision;
  }

  async function saveAutoCheckpoint(force = false) {
    if (!force && Date.now() - lastCheckpointAt < CHECKPOINT_INTERVAL_MS) return;
    if (liveDirty) await publishLive(true);
    lastCheckpointAt = Date.now();
    const checkpoint = buildCheckpoint();
    try {
      await store({ scanRecoveryCheckpoint: checkpoint });
    } catch {
      await assertOwner();
      checkpoint.seenIds = cursorAnchorIds.slice(-ANCHOR_COUNT);
      await store({ scanRecoveryCheckpoint: checkpoint });
    }
  }

  async function report(extra = {}) {
    const state = {
      scanning: true,
      phase: document.hidden ? "scanningInBackground" : "scanning",
      scanned: totalScanned,
      unfinished: publishedCount,
      scrolls,
      tabHidden: document.hidden,
      updatedAt: new Date().toISOString(),
      ...extra
    };
    if (stopRequested) { state.phase = "stopping"; }
    await store({ scanState: state });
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
    // Original cadence: collect soon after a mutation, without a one-second
    // floor. Loading/continuation checks still prevent premature completion.
    if (!stopRequested) await sleep(200);
  }

  async function pushScroll(recovery = false) {
    if (stopRequested) return;
    const root = document.scrollingElement || document.documentElement;
    const cards = (document.querySelector("ytd-browse") || document).querySelectorAll(CARD_SELECTOR);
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
      if (!scanControl?.active || scanControl.sessionId !== sessionId) throw new ScanCancelled();
      if (scanControl.stopRequestedAt) stopRequested = true;
    } catch (error) { if (error instanceof ScanCancelled) throw error; }
    return stopRequested;
  }

  async function waitForNetwork() {
    while (!stopRequested && navigator.onLine === false) {
      if (await syncStopSignal()) break;
      await publishLive().catch(() => {});
      await saveAutoCheckpoint().catch(() => {});
      await report({ phase: "waitingForNetwork" }).catch(() => {});
      await sleep(2000);
    }
  }

  async function hydrateCheckpoint() {
    const { scanRecoveryCheckpoint, scanCompletedMarker, videos = [] } = await chrome.storage.local.get([
      "scanRecoveryCheckpoint",
      "scanCompletedMarker", "videos"
    ]);
    if (mode === "headOnly" && scanCompletedMarker?.headAnchorIds?.length) {
      baselineIds = new Set(scanCompletedMarker.headAnchorIds);
      return true;
    }
    if (!scanRecoveryCheckpoint) return false;
    targetScrollY = Number(scanRecoveryCheckpoint.targetScrollY) || 0;
    const candidateIds = new Set(scanRecoveryCheckpoint.candidateIds || []);
    candidates = new Map((scanRecoveryCheckpoint.candidates || videos.filter((video) => candidateIds.has(video.id)))
      .map((video) => [video.id, video]));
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
    await collectVisible();
    await publishLive(true);
    const saveStartedAt = Date.now();
    await store({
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
    const progressReadFailed = totalScanned > 0 && !progressDetected;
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

    await store({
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
    releaseProtection();
    finalizing = false;
    candidates.clear();
    seenIds.clear();
    baselineIds.clear();
    cardCache = new WeakMap();
    dirtyCards = new WeakSet();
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
    releaseProtection();
    if (error instanceof ScanCancelled || revoked) {
      scanning = false;
      finalizing = false;
      observer?.disconnect();
      candidates.clear();
      seenIds.clear();
      baselineIds.clear();
      cardCache = new WeakMap();
      dirtyCards = new WeakSet();
      return;
    }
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
      await store({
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
    try {
      await chrome.runtime.sendMessage({
        type: "SCAN_FINISHED", sessionId, reason: "interrupted",
        details: { error: message, scanned: totalScanned }
      });
    } catch {}
    candidates.clear();
    seenIds.clear();
    baselineIds.clear();
    cardCache = new WeakMap();
    dirtyCards = new WeakSet();
  }

  async function startScan(newSessionId, requestedMode) {
    if (scanning || finalizing) return;
    if (location.pathname !== "/feed/history") throw new Error("notHistoryPage");
    scanning = true;
    revoked = false;
    stopRequested = false;
    sessionId = newSessionId;
    acquireProtection();
    mode = requestedMode || "fresh";
    candidates = new Map();
    seenIds = new Set();
    baselineIds = new Set();
    headAnchorIds = [];
    cursorAnchorIds = [];
    headOverlapFound = false;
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
    progressDetected = false;
    cardCache = new WeakMap();
    dirtyCards = new WeakSet();
    lastProgressAt = Date.now();

    const hasCheckpoint = mode !== "fresh" && await hydrateCheckpoint();
    if (revoked) throw new ScanCancelled();
    const root = document.scrollingElement || document.documentElement;
    root.scrollTo({ top: 0, behavior: "auto" });
    await sleep(400);
    observer = new MutationObserver((records) => {
      for (const record of records) {
        const card = record.target.nodeType === 1
          ? record.target.closest(CARD_SELECTOR) : record.target.parentElement?.closest(CARD_SELECTOR);
        if (card) dirtyCards.add(card);
      }
      mutationEpoch += 1;
    });
    observer.observe(document.querySelector("ytd-browse") || document.documentElement, {
      childList: true, subtree: true, attributes: true, characterData: true,
      attributeFilter: ["style", "class", "aria-valuenow", "value", "href", "title", "aria-label", "src"]
    });
    await waitForNetwork();
    await report({ phase: hasCheckpoint ? "syncingLatest" : "starting" });
    await publishLive(true);

    for (let attempt = 0; attempt < 20 && !stopRequested; attempt += 1) {
      await collectVisible();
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

    // A previous completed marker only tells us where the last scan started;
    // it cannot prove that older dashboard videos still exist in Watch History.
    // Continue to the bottom so deleted videos are removed by the authoritative
    // full-scan commit in finalizeResults().
    if (hasCheckpoint && headOverlapFound && targetScrollY > root.scrollTop) {
      root.scrollTo({ top: targetScrollY, behavior: "auto" });
      await sleep(400);
      await collectVisible();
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
      const added = await collectVisible();
      await publishLive();

      if (hasCheckpoint && headOverlapFound &&
          targetScrollY > root.scrollTop && root.scrollHeight >= targetScrollY) {
        root.scrollTo({ top: targetScrollY, behavior: "auto" });
        await sleep(300);
        await collectVisible();
      }

      const moved = root.scrollTop > beforeY + 4 || root.scrollHeight > beforeHeight;
      noNewRounds = added > 0 ? 0 : noNewRounds + 1;
      const atBottom = root.scrollTop + window.innerHeight >= root.scrollHeight - 12;
      const loading = loadingVisible();
      const continuation = Array.from(document.querySelectorAll("ytd-continuation-item-renderer"))
        .some((node) => node.getBoundingClientRect().height > 0);
      await report({
        phase: hasCheckpoint && !headOverlapFound ? "syncingLatest" : "scanning",
        moved,
        atBottom,
        loading
      });
      await saveAutoCheckpoint();

      if (noNewRounds >= 12 && atBottom && !loading && !continuation) {
        await finalize("completed");
        return;
      }
      if (Date.now() - lastProgressAt > 90000 || seenIds.size >= MAX_SEEN_IDS) {
        await finalize("stalled");
        return;
      }
    }
    if (stopRequested) await finalize("stopped");
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "RESET_SCANNER") {
      releaseProtection();
      revoked = true;
      stopRequested = true;
      observer?.disconnect();
      sendResponse({ ok: true });
      return;
    }
    if (message?.sessionId && message.type !== "START_SCAN" && message.sessionId !== sessionId) {
      sendResponse({ ok: false, scanning: false });
      return;
    }
    if (message?.type === "START_SCAN") {
      if (revoked || ((scanning || finalizing) && sessionId !== message.sessionId)) {
        sendResponse({ ok: false, scanning });
        return;
      }
      startScan(message.sessionId, message.mode).catch(handleFatal);
      sendResponse({ ok: true });
    } else if (message?.type === "STOP_SCAN") {
      releaseProtection();
      stopRequested = true;
      const root = document.scrollingElement || document.documentElement;
      root.scrollTo({ top: root.scrollTop, behavior: "auto" });
      sendResponse({ ok: true, scanning });
    } else if (message?.type === "SCAN_PULSE") {
      // A pulse must not mask a stuck loop with a fabricated heartbeat.
      sendResponse({ ok: true, scanning });
    } else if (message?.type === "WAKE_SCAN") {
      sendResponse({ ok: true, scanning });
    }
    return true;
  });

  // Only the scan loop writes results. Visibility/network callbacks used to race
  // with finalize(), sometimes restoring an active live snapshot after Stop.
  chrome.runtime.sendMessage({ type: "SCANNER_READY" }).then((response) => {
    if (response?.ok) startScan(response.sessionId, response.mode).catch(handleFatal);
  }).catch(() => {});

  window.addEventListener("pagehide", releaseProtection);

  if (window.__YT_UNFINISHED_ENABLE_TEST_HOOKS__) {
    window.__YT_UNFINISHED_TEST_HOOKS__ = { mergeResults, finalizeResults, compactVideo, progressFromCard, collectVisible, waitForMutation };
  }
})();
