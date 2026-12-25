// Shows on YouTube's own pages how far each video was watched, also after YouTube
// itself has forgotten it. Where YouTube draws its own bar, that one stays.
(() => {
  const PICTURES = "yt-thumbnail-view-model, ytd-thumbnail";
  const YOUTUBES_BAR = "yt-thumbnail-overlay-progress-bar-view-model, ytd-thumbnail-overlay-resume-playback-renderer";
  const VIDEO = 'a[href*="/watch?"]';
  const known = new Map(); // id -> percent, null (watched, position forgotten) or undefined (never watched).
  let waiting = 0;

  function draw(picture) {
    const link = picture.closest(VIDEO) || picture.querySelector(VIDEO);
    const id = /[?&]v=([\w-]{11})/.exec(link?.getAttribute("href"))?.[1];
    const progress = known.get(id);
    const place = picture.localName === "ytd-thumbnail" ? link || picture : picture;
    if (progress === undefined || picture.closest("yt-collection-thumbnail-view-model") || picture.querySelector(YOUTUBES_BAR)) {
      if (place.dataset.unfinishedBar) delete place.dataset.unfinishedBar;
    } else {
      const bar = progress === null ? "forgotten" : String(Math.max(10, progress)); // YouTube draws no shorter bar either.
      if (place.dataset.unfinishedBar !== bar) {
        place.dataset.unfinishedBar = bar;
        place.style.setProperty("--unfinished-bar", `${bar}%`);
      }
    }
    return known.has(id) ? null : id;
  }

  async function update() {
    waiting = 0; // What changes from here on needs another look.
    const pictures = [...document.querySelectorAll(PICTURES)];
    const ids = [...new Set(pictures.map(draw).filter(Boolean))];
    if (ids.length) {
      const bars = await chrome.runtime.sendMessage({ type: "bars", ids });
      ids.forEach((id) => known.set(id, bars[id]));
      pictures.forEach(draw);
    }
  }

  // A message fails for good once the extension has been updated or removed.
  const look = () => { waiting ||= setTimeout(() => update().catch(() => observer.disconnect()), 250); };
  const observer = new MutationObserver(look);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ["href"] });
  look();
})();
