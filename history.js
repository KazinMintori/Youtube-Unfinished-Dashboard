// Reads a complete YouTube watch history as data, without opening or rendering
// the History page. Everything here is pure: the caller supplies `request`.

// YouTube needs about 0.6 s per page however many are requested together.
export const LANES = 12;
const YOUTUBE_FOUNDED = 1108339200; // 14 Feb 2005. No history entry can be older.
const DAY = 86400;

// ---------------------------------------------------------------------------
// Continuation tokens
//
// A History continuation token is a small protobuf message. Its only payload is
// the timestamp of the last entry already served, so a token can be written for
// any moment. That is what allows several parts of the history to be read at once.
// ---------------------------------------------------------------------------

const ROOT = 80226972;
const CURSOR = 337496937;

const toBase64Url = (bytes) => btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_");
const fromBase64Url = (text) => atob(decodeURIComponent(text).replace(/-/g, "+").replace(/_/g, "/"));

function varint(value) {
  let bytes = "";
  for (; value > 127; value = Math.floor(value / 128)) bytes += String.fromCharCode((value % 128) | 128);
  return bytes + String.fromCharCode(value);
}
const numberField = (field, value) => varint(field * 8) + varint(value);
const bytesField = (field, bytes) => varint(field * 8 + 2) + varint(bytes.length) + bytes;

function readFields(bytes) {
  const fields = {};
  let offset = 0;
  const next = () => {
    let value = 0;
    let scale = 1;
    let byte;
    do {
      if (offset >= bytes.length) throw new Error("truncated");
      byte = bytes.charCodeAt(offset++);
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte & 128);
    return value;
  };
  while (offset < bytes.length) {
    const tag = next();
    if (tag % 8 === 0) fields[Math.floor(tag / 8)] = next();
    else if (tag % 8 === 2) {
      const length = next();
      fields[Math.floor(tag / 8)] = bytes.slice(offset, offset + length);
      offset += length;
    } else throw new Error("unknownWireType");
  }
  return fields;
}

export function writeCursor({ seconds, nanos = 0, sections = 1 }) {
  const cursor = bytesField(CURSOR, bytesField(1, numberField(1, seconds) + numberField(2, nanos)));
  const params = numberField(1, sections) + bytesField(15, toBase64Url(cursor).replace(/=+$/, ""));
  return encodeURIComponent(toBase64Url(bytesField(ROOT,
    bytesField(2, "FEhistory") + bytesField(3, encodeURIComponent(toBase64Url(params))) +
    bytesField(35, "browse-feedFEhistory"))));
}

// Returns null unless rebuilding the token reproduces it exactly. If YouTube
// ever changes the format, the reader falls back to following its own tokens.
export function readCursor(token) {
  try {
    const params = readFields(fromBase64Url(readFields(readFields(fromBase64Url(token))[ROOT])[3]));
    const time = readFields(readFields(readFields(fromBase64Url(params[15]))[CURSOR])[1]);
    const cursor = { seconds: time[1], nanos: time[2] || 0, sections: params[1] };
    return writeCursor(cursor) === token ? cursor : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

const CARDS = "lockupViewModel(contentId,contentType," +
    "contentImage.thumbnailViewModel.overlays.thumbnailBottomOverlayViewModel(" +
      "badges.thumbnailBadgeViewModel.text,progressBar.thumbnailOverlayProgressBarViewModel.startPercent)," +
    "metadata.lockupMetadataViewModel(title.content,metadata.contentMetadataViewModel.metadataRows(" +
      "metadataParts.text.content,badges.badgeViewModel(badgeStyle,badgeText)))," +
    "rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.startTimeSeconds)," +
  "videoRenderer(videoId,title.runs.text,lengthText.simpleText,shortBylineText.runs.text," +
    "thumbnailOverlays.thumbnailOverlayResumePlaybackRenderer.percentDurationWatched," +
    "navigationEndpoint.watchEndpoint.startTimeSeconds,badges.metadataBadgeRenderer(style,label))";
const SECTIONS = "(continuationItemRenderer.continuationEndpoint.continuationCommand.token," +
  `itemSectionRenderer.contents(${CARDS},shelfRenderer.content.verticalListRenderer.items(${CARDS}),` +
  "reelShelfRenderer.items.shortsLockupViewModel.entityId))";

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
  if (bar >= 100) video.progress = 100;
  else if (Number.isFinite(bar)) {
    // YouTube never draws the bar shorter than 10%, so the resume position is
    // the better source. A 10% bar without one means the video barely started.
    video.resumeAt = resumeAt > 0 ? resumeAt : 0;
    const exact = video.resumeAt && duration ? (resumeAt / duration) * 100 : bar > 10 ? bar : 0;
    video.progress = Math.min(99, Math.round(exact * 10) / 10);
  }
  if (badges.some((badge) => MEMBERS_ONLY.test(badge?.trim() || ""))) video.membersOnly = true;
  return video;
}

function fromLockup(card) {
  const overlay = card.contentImage?.thumbnailViewModel?.overlays
    ?.map((item) => item.thumbnailBottomOverlayViewModel).find(Boolean);
  const meta = card.metadata?.lockupMetadataViewModel;
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  return makeVideo({
    id: card.contentId,
    title: meta?.title?.content,
    channel: rows[0]?.metadataParts?.[0]?.text?.content,
    length: overlay?.badges?.map((badge) => badge.thumbnailBadgeViewModel?.text).find(clockSeconds),
    bar: overlay?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent,
    resumeAt: card.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.startTimeSeconds,
    badges: rows.flatMap((row) => row.badges || [])
      .flatMap(({ badgeViewModel: badge }) => [badge?.badgeStyle, badge?.badgeText])
  });
}

function fromVideoRenderer(card) {
  const text = (value) => value?.runs?.map((run) => run.text).join("");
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
  const shorts = []; // IDs only. Shorts have no resume position.
  const collect = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.lockupViewModel) {
      const { contentId: id, contentType: type } = node.lockupViewModel;
      if (!/^[\w-]{11}$/.test(id || "")) return; // Playlists and mixes.
      if (/SHORT/.test(type)) shorts.push(id);
      else videos.push(fromLockup(node.lockupViewModel));
    } else if (node.videoRenderer) videos.push(fromVideoRenderer(node.videoRenderer));
    else if (node.shortsLockupViewModel) shorts.push(node.shortsLockupViewModel.entityId?.slice(-11));
    else Object.values(node).forEach(collect);
  };
  sections.forEach(collect);
  return {
    videos,
    shorts,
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

// Whether `next` starts inside the list `ids` and holds the rest of it.
function continues(ids, next) {
  const start = ids.indexOf(next.find((id) => ids.includes(id)));
  const rest = start < 0 ? [] : ids.slice(start);
  const found = new Set(next);
  // Entries can move while the history is being read, so a few may be missing.
  return rest.length >= 10 && rest.filter((id) => found.has(id)).length >= rest.length * 0.8;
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
    if (page.signedOut) throw new Error("signedOut");
    // An entry type the mask does not describe: read this page again in full.
    if (page.unknown && mask) return parsePage(await request(body, null));
    return page;
  }

  let pages = 1;

  // YouTube can end a page without a token although older entries exist, for
  // example when a single day fills the page. This looks for a page that starts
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
      if (segment.at - cursor > 1 && !continues(ids, found)) {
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
      if (older) [ids, gap] = [found, null];
      else if (found.length <= ids.length / 2) return false; // Room to spare, and still nothing older.
      step = older > found.length / 2 ? moved : moved * 3;
    }
    return false;
  }

  const first = await readPage({ browseId: "FEhistory" });
  let start = first.token ? readCursor(first.token) : null;
  onPage({ ...first, from: now, to: start?.seconds ?? now });
  if (start?.seconds <= since) return { complete: true, pages };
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
