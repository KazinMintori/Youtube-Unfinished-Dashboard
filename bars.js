// Shows on YouTube's own pages how far each video was watched, also after YouTube
// itself has forgotten it. Where YouTube draws its own bar, that one stays.
(() => {
  const PICTURES = "yt-thumbnail-view-model, ytd-thumbnail";
  const YOUTUBES_BAR = "yt-thumbnail-overlay-progress-bar-view-model, ytd-thumbnail-overlay-resume-playback-renderer";
  const VIDEO = 'a[href*="/watch?"], a[href*="/shorts/"]';
  const known = new Map(); // id -> percent, null (watched, position forgotten) or undefined (never watched).
  // YouTube may replace a direct History search URL as it starts up.
  let target = location.pathname === "/feed/history" && /^#unfinished=([\w-]{11})$/.exec(location.hash)?.[1];
  let query = target && new URLSearchParams(location.search).get("query");
  let waiting = 0;

  function draw(picture) {
    const link = picture.closest(VIDEO) || picture.querySelector(VIDEO);
    const id = /(?:[?&]v=|\/shorts\/)([\w-]{11})(?:[&#?]|$)/.exec(link?.getAttribute("href"))?.[1];
    link?.toggleAttribute("data-unfinished-target", Boolean(target && id === target));
    const progress = known.get(id);
    const place = picture.localName === "ytd-thumbnail" ? link || picture : picture;
    if (target || progress === undefined || picture.closest("yt-collection-thumbnail-view-model") || picture.querySelector(YOUTUBES_BAR)) {
      if (place.dataset.unfinishedBar) {
        delete place.dataset.unfinishedBar;
        place.style.removeProperty("--unfinished-bar");
      }
    } else {
      const bar = progress === null ? "forgotten" : String(Math.max(10, progress)); // YouTube draws no shorter bar either.
      if (place.dataset.unfinishedBar !== bar) {
        place.dataset.unfinishedBar = bar;
        place.style.setProperty("--unfinished-bar", progress === null ? "0%" : `${bar}%`);
      }
    }
    return target || known.has(id) ? null : id;
  }

  async function update() {
    waiting = 0; // What changes from here on needs another look.
    if (location.pathname !== "/feed/history") target = query = null;
    if (query && document.readyState !== "loading") {
      const input = document.querySelector('form[action="/feed/history"] input[name="query"]');
      if (input) {
        const term = query;
        query = null;
        if (!input.value && document.activeElement !== input) {
          input.value = term;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        }
      }
    }
    const pictures = [...document.querySelectorAll(PICTURES)];
    const ids = [...new Set(pictures.map(draw).filter(Boolean))];
    if (ids.length) {
      const bars = await chrome.runtime.sendMessage({ type: "bars", ids });
      ids.forEach((id) => known.set(id, Object.hasOwn(bars, id) ? bars[id] : undefined));
      pictures.forEach(draw);
    }
  }

  // A message fails for good once the extension has been updated or removed.
  const look = () => { waiting ||= setTimeout(() => update().catch(() => observer.disconnect()), 250); };
  const observer = new MutationObserver(look);
  addEventListener("DOMContentLoaded", look);
  const refresh = () => { known.clear(); look(); };
  addEventListener("yt-navigate-finish", refresh);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  observer.observe(document, { childList: true, subtree: true, attributeFilter: ["href"] });
  look();
})();
