// Optional visual smoke check: requires Puppeteer and its installed browser.
const puppeteer = require('puppeteer');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await puppeteer.launch({ headless: true,
    userDataDir: path.join(process.env.TEMP || require('node:os').tmpdir(), 'unfinished-ui-check-' + Date.now()) });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => /^https?:/.test(request.url()) ? request.abort() : request.continue());
    await page.evaluateOnNewDocument(() => {
      const listeners = [];
      const data = { settings: { language: 'vi' },
        scanState: { scanning: true, phase: 'scanning', scanned: 231, unfinished: 25 },
        videos: Array.from({ length: 2000 }, (_, i) => ({ id: String(i), title: 'Video ' + i,
          channel: 'Channel', progress: 25, discoveredAt: String(i),
          url: 'https://www.youtube.com/watch?v=' + i, thumbnail: '' })) };
      window.testMessages = [];
      window.chrome = { storage: { onChanged: { addListener(fn) { listeners.push(fn); } }, local: {
        async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, data[k]])); },
        async set(values) {
          const changes = {};
          for (const [key, value] of Object.entries(values)) {
            changes[key] = { oldValue: data[key], newValue: value }; data[key] = value;
          }
          listeners.forEach(fn => fn(changes));
        }
      } }, runtime: { async sendMessage(message) {
        window.testMessages.push(message.type);
        if (message.type === 'RESET_EXTENSION_REQUEST') {
          await chrome.storage.local.set({ videos: [], settings: { language: 'en' },
            scanState: { scanning: false, phase: 'reset' } });
        }
        return { ok: true };
      } } };
    });
    await page.setViewport({ width: 360, height: 650, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'popup.html')).href);
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('231'));
    assert.equal(await page.$eval('#stop', el => el.disabled), false);
    const layout = await page.evaluate(() => {
      const stop = document.querySelector('#stop').getBoundingClientRect();
      const reset = document.querySelector('#reset').getBoundingClientRect();
      const privacy = document.querySelector('.privacy').getBoundingClientRect();
      const style = getComputedStyle(document.querySelector('#reset'));
      return { below: reset.top >= stop.bottom, inside: reset.right <= 360,
        overflow: document.documentElement.scrollWidth > 360,
        footerAligned: privacy.top >= reset.top && privacy.bottom <= reset.bottom,
        noCard: style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '0px' };
    });
    assert.deepEqual(layout, { below: true, inside: true, overflow: false, footerAligned: true, noCard: true });
    if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT });
    await page.click('#reset');
    assert.equal(await page.$eval('#resetDialog', el => el.open), true);
    await page.click('button[value=cancel]');
    assert.equal(await page.evaluate(() => testMessages.includes('RESET_EXTENSION_REQUEST')), false);
    await page.click('#reset');
    await page.click('button[value=reset]');
    await page.waitForFunction(() => !document.querySelector('#scan').classList.contains('hidden'));
    assert.equal(await page.evaluate(() => testMessages.filter(x => x === 'RESET_EXTENSION_REQUEST').length), 1);
    await page.setViewport({ width: 1200, height: 850 });
    await page.goto(pathToFileURL(path.resolve(__dirname, '..', 'dashboard.html')).href);
    await page.waitForSelector('.video-card');
    assert.equal(await page.$$eval('.video-card', elements => elements.length), 60);
    await page.click('#showMore');
    assert.equal(await page.$$eval('.video-card', elements => elements.length), 120);
    await page.type('#search', 'Video 1999');
    await page.waitForFunction(() => document.querySelectorAll('.video-card').length === 1);
    assert.equal(await page.$eval('.video-title', el => el.textContent), 'Video 1999');
    assert.deepEqual(errors, []);
    console.log('UI smoke passed: compact unframed footer reset, cancel/reset, 2,000-video pagination and full-library search.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
