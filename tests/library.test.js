import test from "node:test";
import assert from "node:assert/strict";
import { addBars, applyPage, fromArray, group, importBackup, noteBars, putBack, remove, toArray } from "../library.js";

const page = (videos, shorts = []) => ({ videos, shorts, from: 2000, to: 1000 });
const video = (id, progress, more = {}) => ({ id: id.padEnd(11, "_"), title: id, channel: "c", duration: 100, progress,
  ...(progress !== null && progress < 100 ? { resumeAt: progress } : {}), ...more });
const key = (id) => id.padEnd(11, "_");

test("unfinished videos are added, finished ones are dropped", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40), video("b", 100), video("c", 0)]), 1);
  assert.deepEqual([...library.keys()], [key("a"), key("c")]);
  applyPage(library, page([video("a", 100)]), 2);
  assert.deepEqual([...library.keys()], [key("c")]);
});

test("newest watched comes first, whatever order the pages arrive in", () => {
  const library = new Map();
  applyPage(library, { videos: [video("old", 10)], shorts: [], from: 500, to: 400 }, 1);
  applyPage(library, { videos: [video("new", 10), video("mid", 10)], shorts: [], from: 900, to: 800 }, 1);
  applyPage(library, { videos: [video("new", 10)], shorts: [], from: 300, to: 200 }, 1);
  assert.deepEqual(toArray(library).map((entry) => entry.title), ["new", "mid", "old"]);
});

test("a position YouTube has forgotten is kept", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40)]), 1);
  applyPage(library, page([video("a", null)]), 2);
  assert.equal(library.get(key("a")).progress, 40);
  assert.equal(group(library.get(key("a")), 2), "middle");
  applyPage(library, page([video("never", null)]), 2);
  assert.equal(library.size, 1);
});

test("the final page stays in viewing order even if all its entries share one timestamp", () => {
  const library = new Map();
  const near = [video("z", 33), video("w", 66), video("a", 1)];
  applyPage(library, { videos: near, shorts: [], from: 1000, to: 1000 }, 1);
  const byId = fromArray([...library.values()].reverse());
  assert.deepEqual(toArray(byId).map((row) => row.title), ["z", "w", "a"]);
});

test("a renamed video with forgotten progress keeps the saved position and gains the correct title", () => {
  const library = new Map();
  applyPage(library, page([video("a", 54, { title: "Old title" })]), 1);
  applyPage(library, page([video("a", null, { title: "New title", channel: "New channel" })]), 2);
  assert.equal(library.get(key("a")).title, "New title");
  assert.equal(library.get(key("a")).channel, "New channel");
  assert.equal(library.get(key("a")).resumeAt, 54);
  applyPage(library, page([video("a", 60, { title: "" })]), 3);
  assert.equal(library.get(key("a")).title, "New title");
});

test("a video that becomes members-only keeps its position and gains the label", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40)]), 1);
  applyPage(library, page([video("a", null, { membersOnly: true })]), 2);
  assert.equal(library.get(key("a")).progress, 40);
  assert.equal(library.get(key("a")).membersOnly, true);
  applyPage(library, page([video("a", 100, { membersOnly: true })]), 3); // A member finished it.
  assert.equal(library.size, 0);
});

test("a removed video returns only after more of it is watched", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40)]), 1);
  remove(library, key("a"));
  applyPage(library, page([video("a", 40)]), 2);
  assert.equal(group(library.get(key("a")), 2), "removed");
  putBack(library, key("a"));
  assert.equal(group(library.get(key("a")), 2), "middle");
  remove(library, key("a"));
  applyPage(library, page([video("a", 60)]), 3);
  assert.equal(group(library.get(key("a")), 3), "middle");
  remove(library, "not in list");
  putBack(library, "not in list");
});

test("a version 2 video removed before the first scan stays removed", () => {
  const library = fromArray([{ id: key("a"), title: "a", channel: "c", progress: 33 }]);
  remove(library, key("a"));
  applyPage(library, page([video("a", 40)]), 1);
  assert.equal(group(library.get(key("a")), 1), "removed");
  applyPage(library, page([video("a", 60)]), 2);
  assert.equal(group(library.get(key("a")), 2), "middle");
});

test("only a complete scan moves a video to Not in History", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40), video("s", 40)]), 1);
  assert.equal(group(library.get(key("a")), 1), "middle");
  applyPage(library, page([], [key("s")]), 2); // Now served as a Short.
  assert.equal(group(library.get(key("a")), 2), "missing");
  assert.equal(group(library.get(key("s")), 2), "middle");
});

test("a bar once seen is kept for good", () => {
  const bars = new Map();
  assert.equal(noteBars(bars, [video("a", 50), video("b", 100), { ...video("c", 0), progress: null }]), true);
  assert.equal(noteBars(bars, [video("a", 50), { ...video("b", 0), progress: null }, { ...video("c", 0), progress: null }]), false);
  assert.deepEqual([...bars.values()], [50, 100, null]);
  noteBars(bars, [video("a", 70)]); // Watched further.
  // From a backup: fills what is missing or forgotten, and changes nothing else.
  addBars(bars, { [key("a")]: 10, [key("c")]: 30, [key("d")]: null, bad: 5, [key("e")]: 101, [key("f")]: "9" }, [video("d", 20), video("g", 40)]);
  assert.deepEqual(Object.fromEntries(bars), { [key("a")]: 70, [key("b")]: 100, [key("c")]: 30, [key("d")]: 20, [key("g")]: 40 });
});

test("groups follow progress", () => {
  const at = (progress) => group({ progress, seen: 1 }, 1);
  assert.deepEqual([0, 4.9, 5, 89.9, 90, 99].map(at), ["started", "started", "middle", "middle", "ending", "ending"]);
});

test("version 2 entries are read and unusable ones skipped", () => {
  const library = fromArray([
    { id: "abcdefghijk", title: "T", channel: "C", url: "x", thumbnail: "y", progress: 25, discoveredAt: "2026-11-26T00:00:00.000Z" },
    { id: "bad", title: "T", progress: 25 }, null, { id: "abcdefghijl", title: "T", progress: 250 }
  ]);
  assert.deepEqual(toArray(library), [{ id: "abcdefghijk", title: "T", channel: "C", duration: 0, progress: 25, resumeAt: 0,
    watchedAt: 1795651200, seen: 0 }]);
  assert.equal(fromArray(undefined).size, 0);
});

test("a backup adds missing videos and never replaces current ones", () => {
  const library = new Map();
  applyPage(library, page([video("a", 40)]), 1);
  const old = { id: "oldbackup__", title: "Old", channel: "", progress: 10 };
  assert.equal(importBackup(library, { format: "youtube-unfinished-dashboard", version: 1, videos: [{ ...old, id: key("a") }, old] }), 1);
  assert.equal(library.get(key("a")).progress, 40);
  const size = library.size;
  for (const bad of [null, {}, { format: "youtube-unfinished-dashboard", videos: 5 },
    { format: "youtube-unfinished-dashboard", videos: [{ ...old, id: "newvideo___" }, { id: "<script>" }] }]) {
    assert.equal(importBackup(library, bad), null);
  }
  assert.equal(library.size, size);
  const saved = JSON.parse(JSON.stringify({ format: "youtube-unfinished-dashboard", version: 2, videos: toArray(library) }));
  const copy = new Map();
  importBackup(copy, saved);
  assert.deepEqual(toArray(copy), toArray(library));
});
