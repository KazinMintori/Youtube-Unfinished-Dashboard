import test from "node:test";
import assert from "node:assert/strict";
import { strategyFor, trackingFor, view } from "../marking.js";
import { parsePage } from "../history.js";
import { fakeYouTube } from "./fake-youtube.mjs";
import { historyQuery } from "../library.js";

test("a title is searched without splitting its formatted number", () => {
  assert.equal(historyQuery("Top 100,000 Moon Photos 🌕"), "Moon Photos");
  assert.equal(historyQuery("Video 107"), "Video 107");
  assert.equal(historyQuery("💀"), "");
});

test("selects the strategy from duration and category, not the title", () => {
  assert.equal(strategyFor(541, "Gaming"), "quick");
  assert.equal(strategyFor(541, "Music"), "music");
  assert.equal(strategyFor(1801, "Music"), "quick");
  assert.equal(strategyFor(42524, "Music"), "hourly");
  assert.equal(strategyFor(86400), "hourly");
  assert.equal(strategyFor(86400.01), "extended");
  assert.throws(() => strategyFor(Infinity));
});
test("live and upcoming videos cannot count as finished recordings", async () => {
  for (const property of ["isLive", "isUpcoming"]) {
    await assert.rejects(trackingFor({ id: "v0000000001" }, { call: async () => ({
      videoDetails: { [property]: true }, playbackTracking: { videostatsPlaybackUrl: { baseUrl: "invalid" } }
    }) }), /unavailable/);
  }
});
const player = (length, samples = []) => {
  const url = kind => ({ baseUrl: `https://s.youtube.com/api/stats/${kind}?docid=v0000000001&len=${length}` });
  return { call: async () => ({
    videoDetails: { videoId: "v0000000001", lengthSeconds: String(length - 1) },
    playbackTracking: { videostatsPlaybackUrl: url("playback"), videostatsWatchtimeUrl: url("watchtime") },
    streamingData: { adaptiveFormats: samples.map(approxDurationMs => ({ approxDurationMs })) }
  }) };
};
test("a rounded thumbnail time can be later than the last audio and video samples", async () => {
  const tracking = await trackingFor({ id: "v0000000001", duration: 5400 }, player(5400, ["5399481", "5399451", "5399490", "0"]));
  assert.equal(tracking.strategy, "quick");
  assert.equal(tracking.endPosition, 5399.451);
  assert.equal(tracking.watchtime.searchParams.get("len"), "5400");
});
test("a video over 24 hours is reported with a length of one hour in every report", async () => {
  const sent = [];
  let bar = 10;
  const { call } = player(373250);
  const api = {
    call: async (endpoint, body) => endpoint === "player" ? call()
      : fakeYouTube([{ id: "v0000000001", duration: 373250, progress: bar, at: 50 }]).browse(body),
    report: async (address, values) => {
      sent.push({ kind: address.pathname.split("/").at(-1), len: address.searchParams.get("len"), st: values.st, et: values.et });
      if (values.et === 3600) bar = 100;
    }
  };
  const signal = new AbortController().signal;
  assert.equal(await view({ id: "v0000000001", duration: 373250 }, signal, { setJob: async () => {}, api }), true);
  assert.ok(sent.every(({ len }) => len === "3600"));
  assert.deepEqual(sent.map(({ kind, st, et }) => [kind, st, et]), [["playback", undefined, undefined],
    ["watchtime", 0, 900], ["watchtime", 900, 1800], ["watchtime", 1800, 2700], ["watchtime", 2700, 3600]]);
});

test("24-hour resume timestamps are numeric even if YouTube sends a string", () => {
  const page = fakeYouTube([{ id: "v0000000001", duration: 373250, progress: 23,
    resumeAt: "86400", at: 50 }]).browse({});
  const [entry] = parsePage(page).videos;
  assert.equal(entry.resumeAt, 86400);
  assert.equal(entry.progress, 23.1);
});
