// Regenerates docs/images from the real extension running on a sample history of
// Blender open films and NASA videos, so no personal history is ever published.
//   node scripts/screenshots.mjs <browser path> <output folder> [stills|demo]
//   ffmpeg -i demo.webm -vf "fps=12,scale=960:-1:flags=lanczos" -c:v libwebp_anim -q:v 62 -loop 0 demo.webp
// AUDIT=1 adds pictures of other sizes and languages, which are not published.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch } from "../tests/browser.mjs";
import { startServer } from "../tests/fake-server.mjs";

const output = resolve(process.argv[3] || "docs/images");
const part = process.argv[4];
mkdirSync(output, { recursive: true });

const NOW = Date.now() / 1000;
const sample = JSON.parse(readFileSync(new URL("sample-history.json", import.meta.url)));
const history = sample.map(([id, duration, percent, channel, title], index) => ({
  id, duration, channel, title, at: NOW - 7200 - index ** 2 * 60000,
  progress: percent ?? 5, ...(percent ? { resumeAt: Math.round((duration * percent) / 100) } : {})
}));
for (let index = 0; index < 9000; index += 1) {
  history.push({ id: `f${String(index).padStart(10, "0")}`, at: NOW - 3600 - index * 7100, duration: 600, progress: 100 });
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const imagesLoaded = (page) => page.waitForFunction(() => [...document.querySelectorAll(".card img")]
  .filter((image) => image.getBoundingClientRect().top < innerHeight).every((image) => image.complete && image.naturalWidth > 0));
const theme = (page, value) => page.$eval(`[name="theme"][value="${value}"]`, (input) => input.click());
const setLanguage = (page, value) => page.$eval("#language", (select, name) => { select.value = name; select.dispatchEvent(new Event("change", { bubbles: true })); }, value);

async function stills() {
  if (process.env.AUDIT) history[4].membersOnly = true;
  const server = await startServer(history, { latency: 600, pageSize: 110 });
  const { browser, page } = await launch(server, { headless: true });
  const shot = async (name, options) => {
    await pause(400);
    await imagesLoaded(page);
    await page.screenshot({ path: join(output, `${name}.webp`), quality: 88, ...options });
  };
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1.5 });
  await setLanguage(page, "en");
  if (process.env.AUDIT) await shot("audit-first");
  await page.click("#scan");
  await page.waitForFunction(() => document.querySelector("#outcome").textContent);
  await page.mouse.move(5, 5);
  if (process.env.AUDIT) await shot("audit-red");
  await page.click(".card:nth-child(2) .remove");
  await page.waitForSelector("#toast:not([hidden])");
  await shot("undo");
  await page.click("#undo");
  await page.type("#search", "moon");
  await page.select("#sort", "shortest");
  await shot("search", { clip: { x: 0, y: 0, width: 1280, height: 680 } });
  await page.$eval("#search", (input) => { input.value = ""; input.blur(); input.dispatchEvent(new Event("input")); });
  await page.select("#sort", "recent");
  await page.click("#settings");
  await shot("settings");
  await page.click("#settingsDialog menu button");
  if (process.env.AUDIT) {
    await theme(page, "light");
    await shot("audit-light");
    await theme(page, "dark");
    await shot("audit-dark");
    await theme(page, "red");
    for (const [name, width] of [["vi", 375], ["es", 768], ["ja", 1440], ["vi", 1920]]) {
      await setLanguage(page, name);
      await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
      await shot(`audit-${name}-${width}`);
      const wide = await page.evaluate(() => [...document.querySelectorAll("body *")]
        .filter((node) => node.checkVisibility() && node.getBoundingClientRect().right > innerWidth + 1 && !node.closest(".groups"))
        .map((node) => node.className || node.id || node.tagName));
      console.log(name, width, "overflow:", wide.slice(0, 5), await page.evaluate(() => document.documentElement.scrollWidth));
    }
    // Copies without scripts, for tools that measure a plain page.
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    for (const name of ["red", "dark", "light"]) {
      await theme(page, name);
      const html = await page.content();
      writeFileSync(join(output, `static-${name}.html`), html.replace(/<script[^>]*><\/script>/g, "")
        .replace(/<link rel="stylesheet"[^>]*>/, `<style>${css.replace("content-visibility: auto; ", "")}</style>`));
    }
    await theme(page, "red");
    await page.setViewport({ width: 375, height: 800, deviceScaleFactor: 1 });
    await page.click("#settings");
    await shot("audit-settings-375");
    await page.click("#reset");
    await shot("audit-reset-375");
  }
  await browser.close();
  server.close();
}

// A short recording of one real session. The pointer is drawn because headless
// browsers do not show one.
async function demo() {
  const server = await startServer(history, { latency: 600, pageSize: 110 });
  const { browser, page } = await launch(server, { headless: true });
  await page.setViewport({ width: 1120, height: 760, deviceScaleFactor: 1 });
  await setLanguage(page, "en");
  await page.evaluate(() => {
    const pointer = document.createElement("div");
    pointer.innerHTML = '<svg width="20" height="26" viewBox="0 0 20 26"><path d="M2 1v20l5-5 3.5 8 3.5-1.5L10.5 15H18z" fill="#111" stroke="#fff" stroke-width="1.8"/></svg>';
    pointer.style.cssText = "position:fixed;left:0;top:0;z-index:9;pointer-events:none;transform:translate(560px,420px)";
    document.body.append(pointer);
    addEventListener("mousemove", ({ clientX, clientY }) => { pointer.style.transform = `translate(${clientX}px,${clientY}px)`; });
  });
  let [x, y] = [560, 420];
  const moveTo = async (selector) => {
    const box = await (await page.$(selector)).boundingBox();
    const [toX, toY] = [box.x + box.width / 2, box.y + box.height / 2];
    for (let step = 1; step <= 18; step += 1) {
      const ease = 1 - (1 - step / 18) ** 3;
      await page.mouse.move(x + (toX - x) * ease, y + (toY - y) * ease);
      await pause(16);
    }
    [x, y] = [toX, toY];
    await pause(180);
  };
  const click = async (selector) => { await moveTo(selector); await page.mouse.click(x, y); };

  const recording = await page.screencast({ path: join(output, "demo.webm"), fps: 20 });
  await pause(700);
  await click("#scan");
  await page.waitForFunction(() => document.querySelector("#outcome").textContent);
  await pause(1500);
  await click('[data-group="ending"]');
  await pause(900);
  await click(".card .finish");
  await page.waitForFunction(() => document.querySelectorAll(".card").length === 2);
  await pause(2200);
  await click('[data-group="all"]');
  await pause(900);
  await click("#search");
  await page.keyboard.type("moon", { delay: 130 });
  await pause(1800);
  await recording.stop();
  await browser.close();
  server.close();
}

if (!part || part === "stills") await stills();
if (!part || part === "demo") await demo();
process.exit(0);
