// The saved list. Pure functions over a Map of id -> entry:
// { id, title, channel, duration, progress, resumeAt, watchedAt, seen, membersOnly?, removedAt? }
// `seen` is the start time of the last scan that found the video in History.
// `removedAt` is the resume position at the moment the user removed it.

export function applyPage(library, { videos, shorts, from, to }, scan) {
  videos.forEach((video, index) => {
    const previous = library.get(video.id);
    const watchedAt = Math.max(Math.round(from - ((from - to) * index) / videos.length), previous?.watchedAt || 0);

    // YouTube forgets progress after about a year. The saved position is then the
    // only copy left.
    if (video.progress === null) {
      if (previous) {
        library.set(video.id, { ...previous, watchedAt, seen: scan, ...(video.membersOnly ? { membersOnly: true } : {}) });
      }
      return;
    }
    if (video.progress === 100) {
      library.delete(video.id);
      return;
    }
    const entry = { ...video, watchedAt, seen: scan };
    // A removed video comes back only when it has been watched since. Entries
    // from version 2 were never seen by a scan and have no position to compare.
    if (previous?.removedAt !== undefined && (!previous.seen || previous.removedAt === video.resumeAt)) {
      entry.removedAt = video.resumeAt;
    }
    library.set(video.id, entry);
  });
  for (const id of shorts) if (library.has(id)) library.get(id).seen = scan;
}

// The bars of all watched videos, kept for good: id -> percent, or null when YouTube
// had forgotten the position before it could be noted. Returns whether anything changed.
export function noteBars(bars, videos) {
  let changed = false;
  for (const { id, progress } of videos) {
    if (progress === null ? bars.has(id) : bars.get(id) === progress) continue;
    bars.set(id, progress);
    changed = true;
  }
  return changed;
}

// Adds bars from storage, a backup or a list of videos. What is known already wins.
export function addBars(bars, saved, videos) {
  for (const [id, progress] of [...Object.entries(saved || {}), ...videos.map((video) => [video.id, video.progress])]) {
    if (/^[\w-]{11}$/.test(id) && (progress === null || number(progress, 0, 100) !== null)) bars.set(id, bars.get(id) ?? progress);
  }
}

export function remove(library, id) {
  const entry = library.get(id);
  if (entry) entry.removedAt = entry.resumeAt ?? 0;
}

export function putBack(library, id) {
  delete library.get(id)?.removedAt;
}

export function toArray(library) {
  return [...library.values()].sort((a, b) => b.watchedAt - a.watchedAt);
}

const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max ? value : null;

// Accepts entries from this version, from earlier versions and from backup files.
export function readEntry(raw) {
  if (!/^[\w-]{11}$/.test(raw?.id || "") || typeof raw.title !== "string") return null;
  const progress = number(raw.progress, 0, 99.9);
  if (progress === null) return null;
  const removedAt = number(raw.removedAt, 0, 1e6);
  return {
    id: raw.id,
    title: raw.title.slice(0, 1000),
    channel: typeof raw.channel === "string" ? raw.channel.slice(0, 300) : "",
    duration: number(raw.duration, 0, 1e6) ?? 0,
    progress,
    resumeAt: number(raw.resumeAt, 0, 1e6) ?? 0,
    watchedAt: number(raw.watchedAt, 0, 1e11) ?? (Date.parse(raw.discoveredAt) / 1000 || 0),
    seen: number(raw.seen, 0, 1e14) ?? 0,
    ...(raw.membersOnly === true ? { membersOnly: true } : {}),
    ...(removedAt === null ? {} : { removedAt })
  };
}

export function fromArray(videos) {
  return new Map((Array.isArray(videos) ? videos : []).map(readEntry).filter(Boolean).map((entry) => [entry.id, entry]));
}

// Adds videos the list does not have. Current entries always win.
// Returns the number added, or null when the file is not a valid backup.
export function importBackup(library, backup) {
  if (backup?.format !== "youtube-unfinished-dashboard" || !Array.isArray(backup.videos)) return null;
  const entries = backup.videos.map(readEntry);
  if (entries.includes(null)) return null;
  const added = entries.filter((entry) => !library.has(entry.id));
  added.forEach((entry) => library.set(entry.id, entry));
  return added.length;
}

export function group(entry, completeScan) {
  if (entry.removedAt !== undefined) return "removed";
  if (entry.seen < completeScan) return "missing";
  return entry.progress < 5 ? "started" : entry.progress >= 90 ? "ending" : "middle";
}
