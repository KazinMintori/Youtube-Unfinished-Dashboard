import assert from "node:assert/strict";
import test from "node:test";
import { zip } from "./takeout-fixture.mjs";
import { historyList, readArchiveEntry, readTakeout, readImport } from "../archive.js";

const one = "v0000000001";
const two = "v0000000002";
const three = "v0000000003";
const four = "v0000000004";
const activity = (title, id = one, time = "2014-01-01T12:00:00.000Z") => ({
  header: "YouTube", title, titleUrl: "https://www.youtube.com/watch?v=" + id,
  subtitles: [{ name: "Channel" }], time, products: ["YouTube"]
});

test("Takeout keeps the latest title per video and never invents a watch position", () => {
  const result = readTakeout([
    activity("Đã xem Lần mới nhất", one, "2025-07-17T05:15:45Z"),
    activity("Watched Earlier"),
    { ...activity("Watched Song", two), titleUrl: "https://music.youtube.com/watch?v=" + two + "&list=abc" },
    { ...activity("Watched Short"), titleUrl: "https://www.youtube.com/shorts/" + three },
    { ...activity("Watched Ad", four), details: [{ name: "From Google Ads" }] },
    { ...activity("Đã xem Quảng cáo", four), details: [{ name: "Từ Quảng cáo trên Google" }] },
    { ...activity("Đã xem Quảng cáo", one, "2026-07-17T05:15:45Z"), details: [{ name: "Từ Quảng cáo trên Google" }] },
    { ...activity("Search"), titleUrl: "https://www.youtube.com/results?search_query=x" },
    { ...activity("Fake"), titleUrl: "https://youtube.com.example.net/watch?v=" + four },
    { ...activity("Channel"), titleUrl: "https://www.youtube.com/channel/" + four },
    activity("Watched malformed", "bad"), null, {}, { ...activity("No link"), titleUrl: undefined }
  ]);
  assert.deepEqual(result.map((v) => v.id), [one, two, three]);
  assert.equal(result[0].title, "Lần mới nhất");
  assert.equal(result[0].channel, "Channel");
  assert.equal(result[0].watchedAt, Date.parse("2025-07-17T05:15:45Z") / 1000);
  assert.equal(result[2].short, true);
  assert.ok(result.every((row) => row.google && row.progress === undefined));
  for (const bad of [undefined, 3, {}, [], [{ titleUrl: "https://www.youtube.com/results" }]]) assert.equal(readTakeout(bad), null);
});

test("the full history keeps completed videos, known percentages and unknown entries separate", () => {
  const archive = [...readTakeout([activity("Watched One"), activity("Watched Two", two)]),
    { id: three, title: "Three", watchedAt: 300, missingBar: true }];
  const active = [{ id: one, title: "New title", progress: 22, resumeAt: 110, duration: 500, watchedAt: 700 }];
  const list = historyList(archive, { [one]: 22, [three]: 100, [four]: null }, active);
  assert.equal(list.length, 4);
  const result = new Map(list.map((entry) => [entry.id, entry]));
  assert.equal(result.get(one).resumeAt, 110);
  assert.equal(result.get(one).google, undefined);
  assert.equal(result.get(two).progress, null);
  assert.equal(result.get(two).google, true);
  assert.equal(result.get(three).progress, 100);
  assert.equal(result.get(three).missingBar, true);
  assert.equal(result.get(four).title, "");
  assert.equal(result.get(four).progress, null);
  assert.deepEqual(active[0].title, "New title");
});

test("Takeout metadata cannot overwrite a real title with an ID, URL or deleted-video placeholder", () => {
  const records = [
    activity("Đã xem https://www.youtube.com/watch?v=" + one, one, "2017-01-01T00:00:00Z"),
    activity("Đã xem Công nghệ & trò chơi 🎯", one),
    activity("Watched " + two, two),
    activity("Watched [Private video]", three),
    activity("「光と色」を視聴しました", four)
  ];
  for (const order of [records, [...records].reverse()]) {
    const titles = Object.fromEntries(readTakeout(order).map((v) => [v.id, v.title]));
    assert.deepEqual(titles, { [one]: "Công nghệ & trò chơi 🎯", [two]: "", [three]: "", [four]: "光と色" });
  }
});

test("Takeout recognises watch links in titles without importing typed search queries", () => {
  const records = [
    { ...activity("Đã xem https://www.youtube.com/watch?v=" + one), titleUrl: undefined },
    { ...activity("Watched A live recording"), titleUrl: "https://www.youtube.com/live/" + two + "?feature=share" },
    { ...activity("Watched A third video"), titleUrl: "https://youtu.be/" + three },
    { ...activity("Searched for https://www.youtube.com/watch?v=" + four), titleUrl: undefined },
    { ...activity("Watched Wrong host"), titleUrl: "https://youtu.be.example.org/" + four }
  ];
  assert.deepEqual(readTakeout(records)?.map(({ id, title }) => [id, title]), [
    [one, ""], [two, "A live recording"], [three, "A third video"]
  ]);
});

test("catalog imports reject invalid ids and ignore supplied positions and external links", () => {
  assert.equal(readArchiveEntry({ id: "bad", title: "Title" }), null);
  const normalized = readArchiveEntry({ id: one, title: "Title", progress: 100, url: "https://example.com", membersOnly: true });
  assert.equal(normalized.progress, undefined);
  assert.equal(normalized.url, undefined);
  assert.equal(normalized.membersOnly, true);
});

test("old saved bars are still searchable but are not current confirmations", () => {
  const rows = [
    { id: one, title: "Yesterday", seen: 10 },
    { id: two, title: "Today", seen: 30 },
    { id: three, title: "Imported" }
  ];
  const entries = historyList(rows, { [one]: 100, [two]: 100, [three]: 40 }, [], 20);
  assert.deepEqual(entries.map((entry) => Boolean(entry.missingBar)), [true, false, true]);
  assert.equal(entries[0].progress, 100);
});

test("direct Takeout ZIP import only opens the watch file, in stored or deflated archives", async () => {
  const json = JSON.stringify([activity("Watched Example")]);
  const plain = new File(["\uFEFF", json], "watch-history.json");
  for (const method of [0, 8]) {
    for (const file of ["watch-history.json", "nhật ký xem.json", "lịch sử xem.json", "再生履歴.json"]) {
      const archive = zip({ "search-history.json": "unrelated", [file]: json }, method);
      assert.deepEqual(await readImport(archive), await readImport(plain));
    }
  }
  await assert.rejects(readImport(zip({ "search-history.json": json })));
  await assert.rejects(readImport(zip({ "watch-history.html": "<p>Not JSON</p>" })));
  await assert.rejects(readImport(new File(["broken"], "takeout.zip")));
  const corrupted = new Uint8Array(await zip({ "watch-history.json": json }, 0).arrayBuffer());
  corrupted[corrupted.indexOf(69, 105)] ^= 1;
  await assert.rejects(readImport(new File([corrupted], "bad.zip")));
});
