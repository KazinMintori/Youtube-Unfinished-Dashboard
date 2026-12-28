// Reads a complete YouTube watch history as data, without opening or rendering
// the History page. Everything here is pure: the caller supplies `request`.

import "./cursor.js";

export const { read: readCursor, write: writeCursor } = globalThis.unfinishedCursor;

// YouTube needs about 0.6 s per page however many are requested together.
export const LANES = 12;
const YOUTUBE_FOUNDED = 1108339200; // 14 Feb 2005. No history entry can be older.
const DAY = 86400;

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

const CARDS = "lockupViewModel(contentId,contentType," +
    "contentImage.thumbnailViewModel.overlays.thumbnailBottomOverlayViewModel(" +
      "badges.thumbnailBadgeViewModel.text,progressBar.thumbnailOverlayProgressBarViewModel.startPercent)," +
    "metadata.lockupMetadataViewModel(title,metadata.contentMetadataViewModel.metadataRows(" +
      "metadataParts.text.content,badges.badgeViewModel(badgeStyle,badgeText)))," +
    "rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.startTimeSeconds)," +
  "videoRenderer(videoId,title,lengthText.simpleText,shortBylineText," +
    "thumbnailOverlays.thumbnailOverlayResumePlaybackRenderer.percentDurationWatched," +
    "navigationEndpoint.watchEndpoint.startTimeSeconds,badges.metadataBadgeRenderer(style,label))";
const SECTIONS = "(continuationItemRenderer.continuationEndpoint.continuationCommand.token," +
  `itemSectionRenderer.contents(${CARDS},shelfRenderer.content.verticalListRenderer.items(${CARDS}),` +
  "reelShelfRenderer.items.shortsLockupViewModel(entityId,overlayMetadata.primaryText)))";

// Asking only for the fields used below makes a page about 40 times smaller.
export const FIELD_MASK = "responseContext.mainAppWebResponseContext.loggedOut," +
  "contents.twoColumnBrowseResultsRenderer.tabs.tabRenderer.content.sectionListRenderer.contents" + SECTIONS + "," +
  "onResponseReceivedActions.appendContinuationItemsAction.continuationItems" + SECTIONS;

const MEMBERS_ONLY = /MEMBERS_ONLY|^(members[- ]only|chỉ dành cho hội viên|s[oó]lo para miembros(?: del canal)?|メンバー限定)$/iu;

function clockSeconds(text) {
  return /^\d+(:\d\d){1,2}$/.test(text || "") ? text.split(":").reduce((total, part) => total * 60 + Number(part), 0) : 0;
}

function makeVideo({ id, title, channel, length, bar, resumeAt, badges }) {
  const duration = clockSeconds(length);
  const video = { id, title: title || "", channel: channel || "", duration, progress: null };
  if (bar === 100) video.progress = 100;
  else if (Number.isFinite(bar) && bar >= 0 && bar < 100) {
    // YouTube never draws the bar shorter than 10%, so the resume position is
    // the better source. A 10% bar without one means the video barely started.
    const seconds = typeof resumeAt === "string" && /^\d+$/.test(resumeAt) ? Number(resumeAt) : resumeAt;
    video.resumeAt = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const exact = video.resumeAt && duration ? (video.resumeAt / duration) * 100 : bar > 10 ? bar : 0;
    video.progress = Math.min(99, Math.round(exact * 10) / 10);
  }
  if (badges.some((badge) => MEMBERS_ONLY.test(badge?.trim() || ""))) video.membersOnly = true;
  return video;
}

function text(value) {
  return value?.content || value?.simpleText || value?.runs?.map((run) => run.text).join("") || "";
}

function fromLockup(card) {
  const overlay = card.contentImage?.thumbnailViewModel?.overlays
    ?.map((item) => item.thumbnailBottomOverlayViewModel).find(Boolean);
  const meta = card.metadata?.lockupMetadataViewModel;
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  return makeVideo({
    id: card.contentId,
    title: text(meta?.title),
    channel: text(rows[0]?.metadataParts?.[0]?.text),
    length: overlay?.badges?.map((badge) => badge.thumbnailBadgeViewModel?.text).find(clockSeconds),
    bar: overlay?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent,
    resumeAt: card.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.startTimeSeconds,
    badges: rows.flatMap((row) => row.badges || [])
      .flatMap(({ badgeViewModel: badge }) => [badge?.badgeStyle, badge?.badgeText])
  });
}

function fromVideoRenderer(card) {
  return makeVideo({
    id: card.videoId,
    title: text(card.title),
    channel: text(card.shortBylineText),
    length: card.lengthText?.simpleText,
    bar: card.thumbnailOverlays?.map((item) => item.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched)
      .find(Number.isFinite),
    resumeAt: card.navigationEndpoint?.watchEndpoint?.startTimeSeconds,
    badges: (card.badges || []).flatMap(({ metadataBadgeRenderer: badge }) => [badge?.style, badge?.label])
  });
}

export function parsePage(json) {
  const sections = json.onResponseReceivedActions
    ?.flatMap((action) => action.appendContinuationItemsAction?.continuationItems || []) ||
    json.contents?.twoColumnBrowseResultsRenderer?.tabs
      ?.flatMap((tab) => tab.tabRenderer?.content?.sectionListRenderer?.contents || []) || [];
  const videos = [];
  const shorts = []; // Shorts have no resume position.
  const shortTitles = {};
  const collect = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.lockupViewModel) {
      const { contentId: id, contentType: type } = node.lockupViewModel;
      if (!/^[\w-]{11}$/.test(id || "")) return; // Playlists and mixes.
      if (/SHORT/.test(type)) {
        shorts.push(id);
        shortTitles[id] = fromLockup(node.lockupViewModel).title;
      } else videos.push(fromLockup(node.lockupViewModel));
    } else if (node.videoRenderer) {
      if (/^[\w-]{11}$/.test(node.videoRenderer.videoId || "")) videos.push(fromVideoRenderer(node.videoRenderer));
    } else if (node.shortsLockupViewModel) {
      const id = node.shortsLockupViewModel.entityId?.slice(-11);
      if (!/^[\w-]{11}$/.test(id || "")) return;
      shorts.push(id);
      shortTitles[id] = text(node.shortsLockupViewModel.overlayMetadata?.primaryText);
    } else Object.values(node).forEach(collect);
  };
  sections.forEach(collect);
  return {
    videos,
    shorts,
    shortTitles,
    // The field mask blanks entry types it does not know.
    unknown: sections.flatMap((section) => section.itemSectionRenderer?.contents || [])
      .filter((entry) => Object.keys(entry).length === 0).length,
    token: sections.findLast((section) => section.continuationItemRenderer)
      ?.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token || null,
    signedOut: json.responseContext?.mainAppWebResponseContext?.loggedOut === true
  };
}

// ---------------------------------------------------------------------------
// Reading everything
// ---------------------------------------------------------------------------

const entryIds = (page) => [...page.videos.map((video) => video.id), ...page.shorts];

// Whether the list `next` still holds the end of `page`, so that nothing lies between them.
// The order says nothing here: a video that is played again and again stands anywhere.
function continues(page, next) {
  const ids = page.videos.length >= 10 ? page.videos.map((video) => video.id) : page.shorts;
  // Entries can move while the history is being read, so a few may be missing.
  return ids.slice(-10).filter((id) => next.includes(id)).length >= 8;
}

// request(body, fieldMask) resolves to parsed JSON, or rejects with
// error.badMask = true when YouTube refuses the mask.
// onPage receives { videos, shorts, from, to }: the page's entries, newest first,
// and the time range they cover in seconds. `since` limits the reading to newer
// entries; the first page is always read.
export async function readHistory({ request, onPage, since = YOUTUBE_FOUNDED, lanes = LANES, now = Date.now() / 1000 }) {
  let mask = FIELD_MASK;

  async function readPage(body) {
    let page;
    try {
      page = parsePage(await request(body, mask));
    } catch (error) {
      if (!mask || !error.badMask) throw error;
      mask = null;
      page = parsePage(await request(body, null));
    }
    // An entry type the mask does not describe: read this page again in full.
    if (page.unknown && mask && !page.signedOut) page = parsePage(await request(body, null));
    if (page.signedOut) throw new Error("signedOut");
    return page;
  }

  let pages = 1;

  // YouTube counts every viewing towards the length of a page but shows a video
  // once per day. After many repeated viewings a page comes out short and ends
  // without a token, although older entries exist. This looks for a page that starts
  // inside such a page and goes on past its end, and moves the segment there.
  // Resolves to false when the page really held the oldest entry.
  async function readPast(page, segment, step) {
    let ids = entryIds(page);
    let gap = null; // A page read from this moment leaves entries out.
    while (ids.length >= 20) { // YouTube never cuts a page this short.
      const cursor = Math.max(segment.until, Math.floor(gap === null ? segment.at - step : (gap + segment.at) / 2));
      const next = await readPage({ continuation: writeCursor({ seconds: cursor + 1 }) });
      const found = entryIds(next);
      pages += 1;
      const last = segment.at - cursor <= 1; // Between here and the gap there is nothing left to try.
      if (!last && !continues(page, found)) {
        gap = cursor;
        continue;
      }
      const seconds = next.token ? readCursor(next.token)?.seconds : undefined;
      if (next.token && !(seconds <= cursor)) throw new Error("historyLoop");
      onPage({ ...next, from: cursor, to: seconds ?? cursor });
      const moved = segment.at - cursor;
      const older = found.filter((id) => !ids.includes(id)).length;
      segment.at = seconds ?? cursor;
      segment.token = next.token;
      if (next.token) return true;
      if (cursor <= segment.until) { // The next segment goes on from here.
        segment.at = segment.until - 1;
        return true;
      }
      if (older || last) [page, ids, gap] = [next, found, null];
      else if (found.length <= ids.length / 2) return false; // Room to spare, and still nothing older.
      step = older > found.length / 2 ? moved : moved * 3;
    }
    return false;
  }

  const first = await readPage({ browseId: "FEhistory" });
  let start = first.token ? readCursor(first.token) : null;
  onPage({ ...first, from: now, to: start?.seconds ?? now });
  if (since === Infinity || start?.seconds <= since) return { complete: true, pages };
  if (!first.token) {
    const segment = { at: Math.floor(now), until: since };
    // An update asks for the newest entries. The first page is enough unless the last one was days ago.
    if (now - since < DAY || !await readPast(first, segment, 3600)) return { complete: true, pages };
    start = { seconds: segment.at };
    first.token = segment.token;
  }

  if (!start) {
    const used = new Set();
    for (let token = first.token; token;) {
      if (used.has(token)) throw new Error("historyLoop");
      used.add(token);
      const page = await readPage({ continuation: token });
      pages += 1;
      onPage({ ...page, from: now - pages, to: now - pages - 1 });
      token = since > YOUTUBE_FOUNDED ? null : page.token; // Without times, an update stops here.
    }
    return { complete: true, pages };
  }

  // Each segment covers entries from `at` back to `until`. The first cuts double
  // in age (three months, six, one year, ...) because the history's length is
  // unknown; later cuts halve whichever segment has the most left to read.
  const queue = [];
  let at = start.seconds;
  for (let age = 91 * DAY; at > since; age *= 2) {
    const until = Math.max(since, Math.floor(now - age));
    if (until < at) {
      queue.push({ at, until, token: queue.length ? null : first.token, span: 0 });
      at = until;
    }
  }
  const active = new Set();
  const deadEnds = [];
  let oldest = { at: Infinity };

  function takeWork() {
    if (queue.length) return queue.shift();
    let best = null;
    let most = 2.5; // Below this many pages, a split costs more than it saves.
    for (const segment of active) {
      const left = segment.span ? (segment.at - segment.until) / segment.span : 0;
      if (left > most) [best, most] = [segment, left];
    }
    if (!best) return null;
    const middle = Math.floor((best.at + best.until) / 2);
    const rest = { at: middle, until: best.until, token: null, span: 0 };
    best.until = middle;
    return rest;
  }

  async function advance(segment) {
    // Starting one second late overlaps the neighbour instead of risking a gap.
    const body = { continuation: segment.token || writeCursor({ seconds: segment.at + 1 }) };
    const page = await readPage(body);
    pages += 1;
    const next = page.token ? readCursor(page.token)?.seconds : segment.at - 1;
    if (page.token && (!(next <= segment.at) || page.token === segment.token)) throw new Error("historyLoop");
    if (page.videos.length && segment.at < oldest.at) oldest = { at: segment.at, id: page.videos.at(-1).id };
    onPage({ ...page, from: segment.at, to: next });
    if (!page.token) {
      const { at } = segment;
      if (await readPast(page, segment, segment.span / 2 || 3600)) return segment.at >= segment.until;
      deadEnds.push({ at, ids: new Set(page.videos.map((video) => video.id)) });
      return false;
    }
    segment.span = Math.max(1, segment.at - next);
    segment.at = next;
    segment.token = page.token;
    return segment.at >= segment.until;
  }

  await new Promise((resolve, reject) => {
    let failed = false;
    const run = async (segment) => {
      active.add(segment);
      try {
        while (!failed && await advance(segment)) fill();
      } catch (error) {
        failed = true;
        reject(error);
      }
      active.delete(segment);
      if (!failed) fill();
    };
    const fill = () => {
      while (active.size < lanes) {
        const segment = takeWork();
        if (!segment) break;
        run(segment);
      }
      if (active.size === 0) resolve();
    };
    fill();
  });

  // A page without a next token claims to hold the oldest entry. If another lane
  // read something older, YouTube cut that stretch short.
  return { complete: deadEnds.every((end) => end.at <= oldest.at || end.ids.has(oldest.id)), pages };
}
