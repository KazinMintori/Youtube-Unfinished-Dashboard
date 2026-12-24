// Loaded before the first paint so the page never flashes in another theme.
document.documentElement.dataset.theme = localStorage.theme || "red";
