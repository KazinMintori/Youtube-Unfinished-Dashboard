// A small stand-in for YouTube's History endpoint, built from the response
// structure of the real one. Used by the unit tests and by the browser test.
import { readCursor, writeCursor } from "../history.js";

const clock = (seconds) => {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  if (!parts[0]) parts.shift();
  return parts.map((part, index) => index ? String(part).padStart(2, "0") : part).join(":");
};

// The menu of an entry. Only a page read in full carries it.
const removal = ({ id }) => ({ menuButton: { buttonViewModel: { onTap: { innertubeCommand: { showSheetCommand: { items: [
  { title: { content: "Save to Watch later" }, onTap: { feedbackEndpoint: { feedbackToken: `other-${id}`, contentId: id, actions: [] } } },
  { title: { content: "Remove from watch history" }, onTap: { feedbackEndpoint: { feedbackToken: `erase-${id}`, contentId: id,
    actions: [{ replaceEnclosingAction: {} }, { hideItemSectionVideosByIdCommand: { videoId: id } }] } } }
] } } } } } });

export function lockup(entry, mask) {
  const bar = entry.progress == null ? {} : { progressBar: { thumbnailOverlayProgressBarViewModel: {
    startPercent: entry.progress >= 100 ? 100 : Math.max(10, Math.floor(entry.progress)) } } };
  return { lockupViewModel: {
    contentId: entry.id,
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: {
      badges: [{ thumbnailBadgeViewModel: { text: clock(entry.duration ?? 600) } }], ...bar } }] } },
    metadata: { lockupMetadataViewModel: { ...(mask ? {} : removal(entry)), title: { content: entry.title ?? `Video ${entry.id}` },
      metadata: { contentMetadataViewModel: { metadataRows: [{
        metadataParts: [{ text: { content: entry.channel ?? "Channel" } }],
        ...(entry.membersOnly ? { badges: [{ badgeViewModel: { badgeStyle: "BADGE_MEMBERS_ONLY" } }] } : {}) }] } } } },
    ...(entry.resumeAt ? { rendererContext: { commandContext: { onTap: { innertubeCommand: {
      watchEndpoint: { startTimeSeconds: entry.resumeAt } } } } } } : {})
  } };
}

const continuation = (token) => ({ continuationItemRenderer: {
  continuationEndpoint: { continuationCommand: { token } } } });

// history: [{ at, id, progress, ... }], in any order.
export function fakeYouTube(history, { pageSize = 100, render = lockup, sign = (cursor) => writeCursor(cursor) } = {}) {
  const entries = [...history].sort((a, b) => b.at - a.at);
  const server = { requests: 0, masks: [] };
  server.browse = (body, mask) => {
    server.requests += 1;
    server.masks.push(mask);
    if (body.query) { // As seen on the real one, its search leaves out members-only videos.
      const matches = entries.filter((item) => !item.membersOnly && item.title?.toLowerCase().includes(body.query.toLowerCase()));
      return fakeYouTube(matches, { pageSize, render, sign }).browse({ browseId: body.browseId }, mask);
    }
    let index = 0;
    if (body.continuation) {
      const cursor = server.tokens?.get(body.continuation) ?? readCursor(body.continuation);
      const limit = cursor.seconds + cursor.nanos / 1e9;
      while (index < entries.length && entries[index].at >= limit) index += 1;
    }
    // Seen on the real one: every viewing takes up room, a video is shown once per day,
    // and a page that comes out short for this reason ends without a token.
    const page = [];
    const shown = new Set();
    for (const room = index + pageSize * 1.25; index < Math.min(room, entries.length) && page.length < pageSize; index += 1) {
      const key = `${Math.floor(entries[index].at / 86400)} ${entries[index].id}`;
      if (!shown.has(key)) page.push(entries[index]);
      shown.add(key);
    }
    const sections = [];
    for (const entry of page) {
      const day = Math.floor(entry.at / 86400);
      if (sections.at(-1)?.day !== day) sections.push({ day, itemSectionRenderer: {
        header: { itemSectionHeaderRenderer: { title: { simpleText: `Day ${day}` } } }, contents: [] } });
      sections.at(-1).itemSectionRenderer.contents.push(render(entry, mask));
    }
    sections.forEach((section) => delete section.day);
    if (index < entries.length && page.length === pageSize) {
      const last = page.at(-1).at;
      const cursor = { seconds: Math.floor(last), nanos: Math.round((last % 1) * 1e9), sections: sections.length };
      const token = sign(cursor);
      if (sign.length > 1 || !readCursor(token)) (server.tokens ??= new Map()).set(token, cursor);
      sections.push(continuation(token));
    }
    const responseContext = { mainAppWebResponseContext: { loggedOut: false } };
    return body.browseId
      ? { responseContext, contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: {
        sectionListRenderer: { contents: sections } } } }] } } }
      : { responseContext, onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: sections } }] };
  };
  return server;
}
