import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatDuration, language, t, useLanguage } from "../i18n.js";

const source = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const languages = ["en", "vi", "es", "ja"];
const keys = [...new Set([
  ...[...source("dashboard.html").matchAll(/data-t(?:-label)?="(\w+)"/g)].map((match) => match[1]),
  ...[...source("dashboard.js").matchAll(/\bt\([^()"]*"(\w+)"(?:[^()"]*"(\w+)")?/g)].flatMap((match) => [match[1], match[2]]).filter(Boolean),
  "all", "started", "middle", "ending", "members", "membersNote", "findHistory", "undo", "tryAgain", "stop", "stopTitle", "removeTitle", "putBackTitle", "signedOut", "finishFailed", "finishRefused", "missing", "removed", "missingNote", "removedNote", "firstText", "noMatch", "noneText",
  "complete", "stopped", "signedOut", "offline", "refused", "unreadable", "empty", "noProgress", "incomplete", "historyNote", "allVideos"
])];

test("every text exists in every language with the same placeholders", () => {
  const values = { count: 2, start: 1, end: 2, time: "T", read: 5, found: 6, ago: "A", seconds: "S", percent: "P", title: "N" };
  const used = {};
  for (const name of languages) {
    useLanguage(name);
    assert.equal(language, name);
    for (const key of keys) {
      const text = t(key, values);
      assert.doesNotMatch(text, /undefined|\{/, `${name}.${key}`);
      if (name !== "en" && text.length > 12) assert.notEqual(text, used[key], `${name}.${key} is not translated`);
      if (name === "en") used[key] = text;
    }
  }
});

test("plurals and numbers follow the language", () => {
  useLanguage("en");
  assert.equal(t("removedMany", { count: 1 }), "1 video removed.");
  assert.equal(t("scanning", { read: 12345, found: 6 }), "Videos read: 12,345. Unfinished: 6.");
  assert.equal(formatDuration(3900), "1 hr 5 min");
  assert.equal(formatDuration(59 * 60 + 40), "1 hr");
  assert.equal(formatDuration(0), "1 sec");
  assert.equal(formatDuration(100 * 3600 + 700), "100 hr");
  useLanguage("vi");
  assert.equal(t("removedMany", { count: 1234 }), "Đã bỏ 1.234 video.");
  useLanguage("xx");
  assert.ok(languages.includes(language));
});
