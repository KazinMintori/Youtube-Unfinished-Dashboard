const state = { persisted: [], dismissed: [], live: null, videos: [], query: "", sort: "recent" };
const grid = document.querySelector("#grid");
const empty = document.querySelector("#empty");
const summary = document.querySelector("#summary");
const template = document.querySelector("#cardTemplate");
const showMore = document.querySelector("#showMore");
let renderLimit = 60;
let renderTimer;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 150);
}
showMore.addEventListener("click", () => {
  renderLimit += 60;
  render();
});

function materialize() {
  const dismissed = new Set(state.dismissed);
  const merged = new Map(
    state.persisted.filter((video) => !dismissed.has(video.id)).map((video) => [video.id, video])
  );
  if (state.live?.active && Array.isArray(state.live.candidates)) {
    for (const video of state.live.candidates) {
      if (video.progress >= 1 && video.progress <= 97 && !dismissed.has(video.id)) {
        merged.set(video.id, video);
      }
    }
  }
  state.videos = Array.from(merged.values());
}

function visibleVideos() {
  const locale = AppI18n.language || "en";
  const query = state.query.trim().toLocaleLowerCase(locale);
  const list = state.videos.filter((video) =>
    !query || `${video.title || ""} ${video.channel || ""}`.toLocaleLowerCase(locale).includes(query)
  );
  const sorters = {
    recent: (a, b) => (b.discoveredAt || "").localeCompare(a.discoveredAt || ""),
    "progress-desc": (a, b) => b.progress - a.progress,
    "progress-asc": (a, b) => a.progress - b.progress,
    title: (a, b) => (a.title || "").localeCompare(b.title || "", locale)
  };
  return list.sort(sorters[state.sort]);
}

function render() {
  const t = AppI18n.t;
  const videos = visibleVideos();
  grid.replaceChildren();
  empty.classList.toggle("hidden", state.videos.length > 0);
  grid.classList.toggle("hidden", state.videos.length === 0);
  summary.textContent = state.videos.length
    ? t("summary", {
      total: state.videos.length,
      filtered: videos.length !== state.videos.length ? t("filtered", { count: videos.length }) : ""
    })
    : t("noVideos");

  showMore.classList.toggle("hidden", videos.length <= renderLimit);
  const fragment = document.createDocumentFragment();
  for (const video of videos.slice(0, renderLimit)) {
    const card = template.content.firstElementChild.cloneNode(true);
    card.querySelectorAll("a").forEach((link) => { link.href = video.url; });
    const title = video.title || t("unknownTitle");
    card.querySelector(".thumbnail").src = video.thumbnail;
    card.querySelector(".thumbnail").alt = t("thumbnailAlt", { title });
    card.querySelector(".video-title").textContent = title;
    card.querySelector(".channel").textContent = video.channel || t("unknownChannel");
    card.querySelector(".progress-label").textContent = `${Math.round(video.progress)}%`;
    card.querySelector(".progress-fill").style.width = `${video.progress}%`;
    card.querySelector(".remaining").textContent = t("remaining", {
      percent: Math.max(1, 100 - Math.round(video.progress))
    });
    const remove = card.querySelector(".remove");
    remove.title = t("remove");
    remove.setAttribute("aria-label", t("remove"));
    remove.addEventListener("click", async () => {
      state.persisted = state.persisted.filter((item) => item.id !== video.id);
      if (!state.dismissed.includes(video.id)) state.dismissed.push(video.id);
      if (state.live?.candidates) {
        state.live.candidates = state.live.candidates.filter((item) => item.id !== video.id);
      }
      materialize();
      const { scanState = {} } = await chrome.storage.local.get("scanState");
      await chrome.storage.local.set({
        videos: state.persisted,
        dismissedIds: state.dismissed,
        scanState: {
          ...scanState,
          unfinished: state.persisted.length,
          updatedAt: new Date().toISOString()
        }
      });
      render();
    });
    fragment.append(card);
  }
  grid.append(fragment);
}

async function load() {
  await AppI18n.init();
  const { videos = [], dismissedIds = [], scanLiveResults = null } = await chrome.storage.local.get([
    "videos",
    "dismissedIds",
    "scanLiveResults"
  ]);
  state.persisted = Array.isArray(videos) ? videos : [];
  state.dismissed = Array.isArray(dismissedIds) ? dismissedIds : [];
  state.live = scanLiveResults;
  materialize();
  render();
}

document.querySelector("#search").addEventListener("input", (event) => {
  state.query = event.target.value;
  renderLimit = 60;
  scheduleRender();
});
document.querySelector("#sort").addEventListener("change", (event) => {
  state.sort = event.target.value;
  renderLimit = 60;
  render();
});
document.querySelector("[data-language-select]").addEventListener("change", async (event) => {
  await AppI18n.setLanguage(event.target.value);
  render();
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.videos) state.persisted = Array.isArray(changes.videos.newValue) ? changes.videos.newValue : [];
  if (changes.dismissedIds) {
    state.dismissed = Array.isArray(changes.dismissedIds.newValue) ? changes.dismissedIds.newValue : [];
  }
  if (changes.scanLiveResults) state.live = changes.scanLiveResults.newValue;
  if (changes.videos || changes.dismissedIds || changes.scanLiveResults) {
    materialize();
    scheduleRender();
  }
  if (changes.settings) AppI18n.init().then(render);
});

load();
