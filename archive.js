import { videoTitle } from "./library.js";

// Google activity establishes that a video was opened, never how far it played.
const validId = (id) => typeof id === "string" && /^[\w-]{11}$/.test(id);

// Read only the watch history. A Takeout ZIP can also contain searches, comments
// and uploads, none of which should be extracted or sent to the worker.
async function watchFile(file) {
  const view = async (start, size) => new DataView(await file.slice(start, start + size).arrayBuffer());
  const tail = await view(Math.max(0, file.size - 65557), 65557);
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end -= 1;
  if (end < 0 || tail.getUint16(end + 4, true)) throw new Error("Invalid or split ZIP");
  const offset = tail.getUint32(end + 16, true);
  const size = tail.getUint32(end + 12, true);
  if (size > 16 * 1024 * 1024 || offset + size > file.size) throw new Error("Invalid ZIP directory");
  const directory = await view(offset, size);
  const decoder = new TextDecoder();
  for (let at = 0; at < size;) {
    if (directory.getUint32(at, true) !== 0x02014b50) throw new Error("Invalid ZIP entry");
    const length = directory.getUint16(at + 28, true);
    const path = decoder.decode(new Uint8Array(directory.buffer, at + 46, length));
    const name = path.split("/").pop().normalize("NFC").toLowerCase().replace(/[-_ ]+/g, " ");
    if (["watch history.json", "nhật ký xem.json", "lịch sử xem.json", "historial de reproducciones.json", "再生履歴.json"].includes(name)) {
      const method = directory.getUint16(at + 10, true);
      const packed = directory.getUint32(at + 20, true);
      const bytes = directory.getUint32(at + 24, true);
      const local = directory.getUint32(at + 42, true);
      if (directory.getUint16(at + 8, true) & 1 || ![0, 8].includes(method) || bytes > 256 * 1024 * 1024) throw new Error("Unsupported ZIP");
      const header = await view(local, 30);
      const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
      if (header.getUint32(0, true) !== 0x04034b50 || start + packed > offset) throw new Error("Invalid ZIP header");
      const stream = file.slice(start, start + packed).stream();
      const content = method === 8 ? stream.pipeThrough(new DecompressionStream("deflate-raw")) : stream;
      const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
        for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
        return value;
      });
      let crc = -1, read = 0, text = "";
      for await (const chunk of content) {
        read += chunk.length;
        if (read > bytes) throw new Error("ZIP size mismatch");
        for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
        text += decoder.decode(chunk, { stream: true });
      }
      if (read !== bytes || (~crc >>> 0) !== directory.getUint32(at + 16, true)) throw new Error("Damaged ZIP");
      return text + decoder.decode();
    }
    at += 46 + length + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
  }
  throw new Error("No watch history JSON in ZIP");
}

export async function readImport(file) {
  const zipped = /\.zip$/i.test(file.name);
  const data = JSON.parse((await (zipped ? watchFile(file) : file.text())).replace(/^\uFEFF/, ""));
  if (zipped && !Array.isArray(data)) throw new Error("Invalid watch history");
  return data;
}

export function readArchiveEntry(row) {
  if (!validId(row?.id) || typeof row.title !== "string") return null;
  return {
    id: row.id,
    title: videoTitle(row.title, row.id),
    channel: typeof row.channel === "string" ? row.channel.slice(0, 300) : "",
    duration: Number.isFinite(row.duration) && row.duration > 0 ? row.duration : 0,
    watchedAt: Number.isFinite(row.watchedAt) && row.watchedAt > 0 ? row.watchedAt : 0,
    seen: Number.isFinite(row.seen) && row.seen > 0 ? row.seen : 0,
    ...(row.membersOnly === true ? { membersOnly: true } : {}),
    ...(row.short === true ? { short: true } : {}),
    ...(row.google === true ? { google: true } : {}),
    ...(row.missingBar === true ? { missingBar: true } : {})
  };
}

export function readTakeout(records) {
  if (!Array.isArray(records)) return null;
  const byId = new Map();
  for (const row of records) {
    const label = typeof row?.title === "string" ? row.title.trim() : "";
    const name = label.replace(/^(?:Watched|Đã xem|Has visto)\s+/iu, "").replace(/^「(.+)」を視聴しました$/u, "$1");
    const address = row?.titleUrl || (name !== label && name);
    if (typeof address !== "string" || !URL.canParse(address)) continue;
    const url = new URL(address);
    if (!["https:", "http:"].includes(url.protocol) ||
        !["www.youtube.com", "youtube.com", "music.youtube.com", "m.youtube.com", "youtu.be"].includes(url.hostname)) continue;
    if (Array.isArray(row.details) && row.details.some((detail) =>
      /^(?:From Google Ads|Từ Google Ads|Từ Quảng cáo trên Google)$/iu.test(detail?.name?.trim?.()))) continue;
    const short = url.pathname.startsWith("/shorts/");
    const id = url.hostname === "youtu.be" ? url.pathname.slice(1) : url.pathname === "/watch" ? url.searchParams.get("v")
      : /^\/(?:shorts|live)\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
    const watchedAt = Date.parse(row.time) / 1000;
    if (!validId(id) || !Number.isFinite(watchedAt)) continue;
    const previous = byId.get(id);
    const title = videoTitle(name, id);
    const channel = row.subtitles?.[0]?.name;
    if (previous?.watchedAt >= watchedAt) {
      previous.title ||= title;
      if (typeof channel === "string") previous.channel ||= channel.slice(0, 300);
      continue;
    }
    byId.set(id, readArchiveEntry({ id, title: title || previous?.title || "", channel: channel || previous?.channel,
      watchedAt, short, google: true, missingBar: true }));
  }
  return byId.size ? [...byId.values()] : null;
}

// Earlier versions kept just the bar for a finished video. Its ID still works
// as a link and search term until the next scan supplies the title.
export function historyList(rows, bars, videos, completeScan = 0) {
  const byId = new Map();
  for (const row of rows) {
    const progress = Object.hasOwn(bars, row.id) ? bars[row.id] : null;
    const missingBar = row.missingBar || (row.seen || 0) < completeScan;
    byId.set(row.id, { ...row, title: videoTitle(row.title, row.id), progress, missingBar, group: "history" });
  }
  for (const [id, progress] of Object.entries(bars)) {
    if (!byId.has(id) && validId(id)) byId.set(id, { id, title: "", channel: "", duration: 0,
      watchedAt: 0, progress, missingBar: true, group: "history" });
  }
  for (const video of videos) {
    const saved = byId.get(video.id);
    byId.set(video.id, { ...video, title: video.title || saved?.title || "", channel: video.channel || saved?.channel || "",
      missingBar: saved?.missingBar || video.seen < completeScan, group: "history" });
  }
  return [...byId.values()];
}

// Keep the large title index outside the frequently updated unfinished list.
// Only the History view and the backup need to load it in full.
let database;
async function transaction(mode, work) {
  database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open("history", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("videos", { keyPath: "id" });
    request.onerror = () => { database = null; reject(request.error); };
    request.onsuccess = () => resolve(request.result);
  });
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("videos", mode);
    tx.onabort = () => reject(tx.error);
    const request = work(tx.objectStore("videos"));
    tx.oncomplete = () => resolve(request?.result);
  });
}

export const readArchive = () => transaction("readonly", (store) => store.getAll());
export const findArchived = (id) => transaction("readonly", (store) => store.get(id));
export const forgetVideo = (id) => transaction("readwrite", (store) => store.delete(id));
export const clearArchive = () => transaction("readwrite", (store) => store.clear());

export function noteVideos(rows) {
  return transaction("readwrite", (store) => {
    for (const row of rows) {
      if (row.title) {
        store.put(row);
        continue;
      }
      const current = store.get(row.id);
      current.onsuccess = () => store.put({ ...row, title: current.result?.title || "",
        channel: row.channel || current.result?.channel || "" });
    }
  });
}

// This endpoint supplies public names without starting playback or using cookies.
export async function publicName(id) {
  if (!validId(id)) return null;
  const saved = await findArchived(id);
  if (videoTitle(saved?.title, id)) return { title: saved.title, channel: saved.channel };
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("url", "https://www.youtube.com/watch?v=" + id);
  url.searchParams.set("format", "json");
  const reply = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!reply.ok) return null;
  const data = await reply.json();
  const title = videoTitle(data.title, id);
  if (!title || new URL(data.thumbnail_url).pathname.split("/")[2] !== id) return null;
  return { title, channel: typeof data.author_name === "string" ? data.author_name.slice(0, 300) : "" };
}

// A newer scan may have arrived during the public lookup. Fill only a missing name.
export function saveName(entry, name) {
  return transaction("readwrite", (store) => {
    const current = store.get(entry.id);
    current.onsuccess = () => {
      const row = current.result || readArchiveEntry(entry);
      if (!videoTitle(current.result?.title, row.id)) store.put({ ...row, title: name.title, channel: name.channel || row.channel });
    };
  });
}

// Fill missing titles, but never replace names or positions from a newer scan.
export async function importArchive(rows) {
  let added = 0;
  await transaction("readwrite", (store) => {
    const existing = store.getAll();
    existing.onsuccess = () => {
      const present = new Map(existing.result.map((row) => [row.id, row]));
      for (const row of rows) {
        const saved = present.get(row.id);
        if (saved) {
          if (row.title && (!videoTitle(saved.title, row.id) || (saved.google && row.google && row.watchedAt > saved.watchedAt))) {
            saved.title = row.title;
            saved.channel = row.channel || saved.channel;
            if (saved.google) saved.watchedAt = Math.max(saved.watchedAt, row.watchedAt);
            store.put(saved);
          }
          continue;
        }
        store.put(row);
        present.set(row.id, row);
        added += 1;
      }
    };
  });
  return added;
}
