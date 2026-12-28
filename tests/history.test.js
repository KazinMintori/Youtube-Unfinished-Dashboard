import test from "node:test";
import assert from "node:assert/strict";
import { FIELD_MASK, parsePage, readCursor, readHistory, writeCursor } from "../history.js";
import { fakeYouTube, lockup } from "./fake-youtube.mjs";

const NOW = 1798000000;
const DAY = 86400;
const videoId = (number) => `v${String(number).padStart(10, "0")}`;

function random(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

async function read(history, options = {}, server = fakeYouTube(history, options)) {
  const seen = new Map();
  let running = 0;
  let peak = 0;
  const pages = [];
  const result = await readHistory({
    now: NOW,
    request: async (body, mask) => {
      peak = Math.max(peak, ++running);
      // Replies arrive out of order, as they do on a network.
      for (let turns = options.delay?.() ?? 1; turns > 0; turns -= 1) await null;
      running -= 1;
      return server.browse(body, mask);
    },
    onPage: (page) => {
      pages.push(page);
      page.videos.forEach((video) => seen.set(video.id, video));
    }
  });
  return { ...result, seen, peak, server, requested: pages };
}

test("a token captured from YouTube is decoded and rebuilt byte for byte", () => {
  const token = writeCursor({ seconds: 1797965501, nanos: 33750000, sections: 3 });
  assert.match(token, /^4qmFsgJMEglGRWhpc3Rvcnka/);
  assert.deepEqual(readCursor(token), { seconds: 1797965501, nanos: 33750000, sections: 3 });
  assert.equal(readCursor("4qmFsgJMEglGRWhpc3Rvcnka"), null);
  assert.equal(readCursor("not a token"), null);
});

test("100 random histories are read without missing a single entry", async () => {
  for (let seed = 1; seed <= 100; seed += 1) {
    const next = random(seed);
    const history = [];
    const count = Math.floor(next() ** 2 * 3000);
    let at = NOW - next() * DAY;
    for (let index = 0; index < count; index += 1) {
      history.push({ at, id: videoId(index), progress: 50 });
      // Bursts, ordinary days, and breaks lasting up to three years.
      const kind = next();
      at -= kind < 0.7 ? next() * 900 : kind < 0.999 ? next() * 2 * DAY : next() * 1000 * DAY;
      if (at < 1120000000) break;
    }
    const delays = random(seed + 1000);
    const pageSize = 1 + Math.floor(next() * 150);
    const result = await read(history, { pageSize, delay: () => 1 + Math.floor(delays() * 8) });
    assert.equal(result.seen.size, history.length, `seed ${seed}`);
    assert.equal(result.complete, true, `seed ${seed}`);
  }
});

test("a long history is read in parallel with little repeated work", async () => {
  const history = Array.from({ length: 30000 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  const { seen, peak, server } = await read(history, { delay: () => 5 });
  assert.equal(seen.size, 30000);
  assert.equal(peak, 12);
  assert.ok(server.requests < 300 * 1.15, `${server.requests} requests for 300 pages`);
});

test("an empty history and a single page both finish", async () => {
  assert.deepEqual((({ complete, pages }) => ({ complete, pages }))(await read([])), { complete: true, pages: 1 });
  const { seen, server } = await read([{ at: NOW - 60, id: videoId(1), progress: 30 }]);
  assert.equal(seen.size, 1);
  assert.equal(server.requests, 1);
});

test("entries sharing one timestamp are all read", async () => {
  const history = Array.from({ length: 400 }, (_, index) => ({ at: NOW - Math.floor(index / 40) * 5000 - 5, id: videoId(index), progress: 5 }));
  assert.equal((await read(history, { pageSize: 40 })).seen.size, 400);
});

test("an unfamiliar token format falls back to following YouTube's own tokens", async () => {
  const history = Array.from({ length: 1000 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  const { seen, peak, complete } = await read(history, { sign: (cursor) => `opaque-${cursor.seconds}` });
  assert.equal(seen.size, 1000);
  assert.equal(peak, 1);
  assert.equal(complete, true);
});

test("pages cut short by repeated viewings do not end the scan", async () => {
  for (let seed = 1; seed <= 100; seed += 1) {
    const next = random(seed);
    const history = [];
    const pageSize = 40 + Math.floor(next() * 110);
    const count = Math.floor(next() * 4000);
    let at = NOW - next() * 3600;
    for (let index = 0; index < count; index += 1) {
      history.push({ at, id: videoId(index), progress: 50 });
      // On crowded days one video is opened again and again. There are ordinary days and long breaks too.
      if (Math.floor(at / (5 * DAY)) % 2) for (let again = next() * 2 - 1; again > 0; again -= 1) history.push({ at: at - again, id: "repeated___", progress: 50 });
      at -= Math.floor(at / (5 * DAY)) % 2 ? next() * 240 : next() < 0.99 ? next() * 9000 : next() * 200 * DAY;
    }
    const { seen, complete, server } = await read(history, { pageSize });
    assert.equal(seen.size, new Set(history.map((entry) => entry.id)).size, `seed ${seed}`);
    assert.equal(complete, true, `seed ${seed}`);
    assert.ok(server.requests < 40 + (history.length / pageSize) * 5, `seed ${seed}: ${server.requests} requests for ${history.length} viewings`);
  }
});

test("a video played over and over never keeps the scan going forever", async () => {
  for (let run = 0; run < 200; run += 1) {
    // Tokens hold whole seconds, so the moment of the scan decides what stands at the start of each page.
    const start = NOW + run * 0.137;
    const today = Array.from({ length: 150 }, (_, index) => ({ at: start - 60 - index * 0.3, id: index % 2 ? "repeated___" : videoId(index), progress: 100 }));
    const older = Array.from({ length: run % 2 ? 1000 : 0 }, (_, index) => ({ at: start - 90000 - index * 12600, id: videoId(1000 + index), progress: 50 }));
    const server = fakeYouTube([...today, ...older]);
    const seen = new Set();
    await readHistory({ now: start + (run * 1.77) % 40,
      request: async (body, mask) => {
        assert.ok(server.requests < 200, `run ${run}: endless`);
        return server.browse(body, mask);
      },
      onPage: (page) => page.videos.forEach((video) => seen.add(video.id)) });
    assert.equal(seen.size, 76 + older.length, `run ${run}`);
  }
});

test("stretches in which YouTube sends no tokens are still read", async () => {
  const history = Array.from({ length: 5000 }, (_, index) => ({ at: NOW - index * 9000 - 5, id: videoId(index), progress: 50 }));
  const server = fakeYouTube(history);
  const { browse } = server;
  server.browse = (body, mask) => {
    const json = browse(body, mask);
    const cursor = body.continuation && readCursor(body.continuation).seconds;
    if (cursor < NOW - 100 * DAY && cursor > NOW - 160 * DAY) {
      const list = json.onResponseReceivedActions[0].appendContinuationItemsAction;
      list.continuationItems = list.continuationItems.filter((item) => !item.continuationItemRenderer);
    }
    return json;
  };
  const { seen, complete } = await read(history, {}, server);
  assert.equal(seen.size, 5000);
  assert.equal(complete, true);
});

test("a stretch that YouTube leaves empty is reported as incomplete", async () => {
  const history = Array.from({ length: 5000 }, (_, index) => ({ at: NOW - index * 9000 - 5, id: videoId(index), progress: 50 }));
  const server = fakeYouTube(history);
  const { browse } = server;
  server.browse = (body, mask) => {
    const cursor = body.continuation && readCursor(body.continuation).seconds;
    return cursor < NOW - 100 * DAY && cursor > NOW - 160 * DAY ? fakeYouTube([]).browse(body, mask) : browse(body, mask);
  };
  assert.equal((await read(history, {}, server)).complete, false);
});

test("a repeated token stops the scan instead of looping", async () => {
  const history = Array.from({ length: 1000 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  await assert.rejects(read(history, { sign: () => "same" }), /historyLoop/);
});

test("a refused field mask is dropped and the scan continues", async () => {
  const history = Array.from({ length: 500 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  const server = fakeYouTube(history);
  const { browse } = server;
  let refused = 0;
  server.browse = (body, mask) => {
    if (!mask) return browse(body, mask);
    refused += 1;
    throw Object.assign(new Error("400"), { badMask: true });
  };
  assert.equal((await read(history, {}, server)).seen.size, 500);
  assert.equal(refused, 1);
});

test("videos in a card type the mask does not know are still found", async () => {
  const history = Array.from({ length: 700 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  const wrapped = (entry, mask) => entry.id.endsWith("7") ? (mask ? {} : { futureCardRenderer: { content: lockup(entry) } }) : lockup(entry);
  assert.equal((await read(history, { render: wrapped })).seen.size, 700);
});

test("only pages holding an unknown entry are read in full", async () => {
  const history = Array.from({ length: 3000 }, (_, index) => ({ at: NOW - index * 3000 - 5, id: videoId(index), progress: 50 }));
  const notice = (entry, mask) => entry.id.endsWith("500") ? (mask ? {} : { noticeRenderer: { text: "…" } }) : lockup(entry);
  const { server, seen } = await read(history, { render: notice });
  assert.equal(seen.size, 2997);
  assert.ok(server.masks.filter((mask) => mask === null).length <= 6);
});

test("a signed-out reply is not mistaken for an empty history", async () => {
  await assert.rejects(readHistory({ now: NOW, onPage() {},
    request: async () => ({ responseContext: { mainAppWebResponseContext: { loggedOut: true } } }) }), /signedOut/);
  const unknown = fakeYouTube([{ at: NOW, id: videoId(1) }], { render: () => ({}) });
  await assert.rejects(readHistory({ now: NOW, onPage() {},
    request: async (body, mask) => mask ? unknown.browse(body) : { responseContext: { mainAppWebResponseContext: { loggedOut: true } } } }), /signedOut/);
});

test("only a bar of exactly 100 confirms a finished video", () => {
  const status = (bar) => parsePage({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [
    { videoRenderer: { videoId: videoId(1), thumbnailOverlays: [
      { thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: bar } }] } }
  ] } }] }).videos[0].progress;
  assert.deepEqual([99, 99.9, 100, 101, -1, null].map(status), [99, 99, 100, null, null, null]);
});

test("the exact resume position replaces YouTube's rounded progress bar", () => {
  const page = (entry) => parsePage(fakeYouTube([{ at: NOW, id: videoId(1), ...entry }]).browse({ browseId: "FEhistory" })).videos[0];
  // Drawn as 10% by YouTube, 2% in reality.
  assert.deepEqual(page({ progress: 2, duration: 5000, resumeAt: 100 }),
    { id: videoId(1), title: `Video ${videoId(1)}`, channel: "Channel", duration: 5000, progress: 2, resumeAt: 100 });
  assert.equal(page({ progress: 100, duration: 60 }).progress, 100);
  assert.equal(page({ progress: 100, duration: 60 }).resumeAt, undefined);
  assert.equal(page({ progress: null }).progress, null);
  // Opened, but YouTube kept no position: drawn as 10%, really just started.
  assert.equal(page({ progress: 3 }).resumeAt, 0);
  assert.equal(page({ progress: 3 }).progress, 0);
  assert.equal(page({ progress: 55 }).progress, 55);
  assert.equal(page({ progress: 99.8, duration: 10000, resumeAt: 9980 }).progress, 99);
  assert.equal(page({ progress: 40, membersOnly: true }).membersOnly, true);
});

test("the older card layout, shelves and Shorts are understood", () => {
  const { videos, shorts, unknown } = parsePage({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [
    { itemSectionRenderer: { contents: [
      { videoRenderer: { videoId: "abcdefghijk", title: { runs: [{ text: "Old " }, { text: "layout" }] },
        lengthText: { simpleText: "1:00:00" }, shortBylineText: { runs: [{ text: "Someone" }] },
        thumbnailOverlays: [{}, { thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 25 } }],
        navigationEndpoint: { watchEndpoint: { startTimeSeconds: 900 } },
        badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_MEMBERS_ONLY" } }] } },
      { shelfRenderer: { content: { verticalListRenderer: { items: [lockup({ id: "shelfvideo1", progress: 40 })] } } } },
      { lockupViewModel: { contentId: "PLsomeplaylist" } },
      { lockupViewModel: { contentId: "short-video", contentType: "LOCKUP_CONTENT_TYPE_SHORT" } },
      { reelShelfRenderer: { items: [{ shortsLockupViewModel: { entityId: "history-shorts-shelf-item-aaaaaaaaaaa" } }] } }
    ] } }] } }] });
  assert.equal(videos.pop().id, "shelfvideo1");
  assert.deepEqual(videos, [{ id: "abcdefghijk", title: "Old layout", channel: "Someone", duration: 3600,
    progress: 25, resumeAt: 900, membersOnly: true }]);
  assert.deepEqual(shorts, ["short-video", "aaaaaaaaaaa"]);
  assert.equal(unknown, 0);
});

test("the field mask has balanced parentheses", () => {
  assert.equal(FIELD_MASK.split("(").length, FIELD_MASK.split(")").length);
});

test("titles survive legacy simpleText, multiple runs and missing lockup text", () => {
  const page = parsePage({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [
    { videoRenderer: { videoId: videoId(1), title: { simpleText: "Cũ nhưng còn tên" } } },
    { videoRenderer: { videoId: videoId(2), title: { runs: [{ text: "Fish " }, { text: "& chips" }] } } },
    { lockupViewModel: { contentId: videoId(3), metadata: { lockupMetadataViewModel: { title: { runs: [{ text: "Lần thứ ba" }] } } } } },
    { shortsLockupViewModel: { entityId: "short-" + videoId(4), overlayMetadata: { primaryText: { content: "Tên Short" } } } }
  ] } }] });
  assert.deepEqual(page.videos.map((v) => v.title), ["Cũ nhưng còn tên", "Fish & chips", "Lần thứ ba"]);
  assert.equal(page.shortTitles[videoId(4)], "Tên Short");
});

test("an update reads only what is newer than the given time", async () => {
  const now = 1.8e9;
  const history = Array.from({ length: 5000 }, (_, index) => ({ at: now - index * 1000, id: `v${String(index).padStart(10, "0")}`, progress: 40 }));
  for (const [newer, most] of [[50, 1], [950, 14]]) {
    const youtube = fakeYouTube(history);
    const read = new Set();
    await readHistory({ request: async (body, mask) => youtube.browse(body, mask), now, since: now - newer * 1000,
      onPage: (page) => page.videos.forEach((video) => read.add(video.id)) });
    assert.ok(history.slice(0, newer).every((entry) => read.has(entry.id)));
    assert.ok(youtube.requests <= most, `${youtube.requests} requests for ${newer} entries`);
  }

  // Repeated viewings end the first page early. That matters only after an absence of days.
  const busy = [...Array.from({ length: 400 }, (_, index) => ({ at: now - index * 60, id: index % 2 ? "repeated___" : `b${String(index).padStart(10, "0")}`, progress: 40 })),
    ...history.map((entry) => ({ ...entry, at: entry.at - 30000 }))];
  for (const [days, wanted, most] of [[0.5, 60, 1], [10, 1200, 25]]) {
    const youtube = fakeYouTube(busy);
    const read = new Set();
    await readHistory({ request: async (body, mask) => youtube.browse(body, mask), now, since: now - days * DAY,
      onPage: (page) => page.videos.forEach((video) => read.add(video.id)) });
    assert.ok(busy.slice(0, wanted).every((entry) => read.has(entry.id)), `${days} days: ${read.size} read`);
    assert.ok(youtube.requests <= most, `${youtube.requests} requests for ${days} days`);
  }
});
