// Runs inside YouTube's own pages and concerns only the History. YouTube counts every
// viewing towards the length of a page but shows a video once per day. After many
// repeated viewings a page comes out short, and YouTube then ends the History there,
// although older videos exist. This lets the page go on loading. It only reads.
(() => {
  const { read: readCursor, write: writeCursor } = globalThis.unfinishedCursor;
  const OURS = "unfinished-dashboard-";
  // Continuation token -> { at, shown?, result?, signal? }: the time its page starts from.
  // The rest belongs to the tokens added here. `shown` is what the page that ended early
  // already holds, `result` the promised answer, `signal` that of the request that gets it.
  const pages = new Map();
  const ask = window.fetch;

  const listOf = (json) => json.onResponseReceivedActions?.find((action) => action.appendContinuationItemsAction)
    ?.appendContinuationItemsAction.continuationItems ||
    json.contents?.twoColumnBrowseResultsRenderer?.tabs?.find((tab) => tab.tabRenderer?.content?.sectionListRenderer)
      ?.tabRenderer.content.sectionListRenderer.contents;
  const tokenOf = (list) => list.find((item) => item.continuationItemRenderer)
    ?.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token;

  // Keeps the videos for which keep(key) is true. A video can stand under several days.
  function filter(list, keep) {
    return list.filter(({ itemSectionRenderer: section }) => {
      if (!section) return true;
      const title = section.header?.itemSectionHeaderRenderer?.title;
      const day = title?.simpleText || title?.runs?.map((run) => run.text).join("") || "";
      section.contents = (section.contents || []).filter((entry) => {
        const shorts = entry.reelShelfRenderer;
        if (shorts?.items) {
          shorts.items = shorts.items.filter((item) => keep(`${day} ${item.shortsLockupViewModel?.entityId?.slice(-11)}`));
          return shorts.items.length > 0;
        }
        const id = entry.lockupViewModel?.contentId || entry.videoRenderer?.videoId;
        return !id || keep(`${day} ${id}`);
      });
      return section.contents.length > 0;
    });
  }
  function keysOf(list) {
    const keys = new Set();
    filter(list, (key) => keys.add(key)); // add() returns the set, so everything is kept.
    return keys;
  }

  // Notes where the next page starts, and adds the token if YouTube left it out.
  function complete(json, at, keys) {
    const list = listOf(json);
    if (!list) return;
    const shown = keys || keysOf(list);
    const token = tokenOf(list);
    if (token) pages.set(token, { at: readCursor(token)?.seconds });
    else if (at && shown.size >= 20) { // YouTube never cuts a page this short.
      const name = OURS + pages.size;
      pages.set(name, { at, shown });
      list.push({ continuationItemRenderer: {
        trigger: "CONTINUATION_TRIGGER_ON_ITEM_SHOWN",
        continuationEndpoint: {
          commandMetadata: { webCommandMetadata: { sendPost: true, apiUrl: "/youtubei/v1/browse" } },
          continuationCommand: { token: name, request: "CONTINUATION_REQUEST_TYPE_BROWSE" }
        }
      } });
    }
  }

  // Finds a page that starts inside the one that ended early and goes on well past its end.
  async function readOn({ at, shown }, read) {
    let gap = null; // A page read from this moment leaves videos out.
    let step = 21600;
    for (let tries = 0; tries < 30; tries += 1) {
      const cursor = Math.floor(gap === null ? at - step : (gap + at) / 2);
      const json = await read(writeCursor({ seconds: cursor + 1 }));
      const list = listOf(json);
      if (!list) return { json };
      const keys = keysOf(list);
      const known = [...keys].filter((key) => shown.has(key)).length;
      // A few can match by chance, when a video was watched twice in one day.
      if (at - cursor > 1 && known < 10) {
        gap = cursor;
        continue;
      }
      at = cursor;
      // A handful of videos is not worth a load, unless the next step has proved too long.
      const enough = gap === null ? keys.size / 4 : 1;
      if (tokenOf(list) || keys.size < 20 || keys.size - known >= enough) {
        list.splice(0, list.length, ...filter(list, (key) => !shown.has(key)));
        return { json, at, keys };
      }
      step *= 3;
    }
    throw new Error("No page goes on from here.");
  }

  async function bodyOf(request) {
    const zipped = request.headers.get("content-encoding") === "gzip";
    return new Response(zipped ? request.body.pipeThrough(new DecompressionStream("gzip")) : request.body).json();
  }

  // Resolves to null for every request that does not concern the History.
  async function answer(request) {
    const body = await bodyOf(request.clone());
    const page = body.browseId === "FEhistory" && !body.params && !body.query
      ? { at: Date.now() / 1000 } : pages.get(body.continuation);
    if (!page) return null;
    if (!page.shown) {
      const response = await ask(request.clone());
      if (!response.ok) return response;
      const json = await response.json();
      complete(json, page.at);
      return Response.json(json);
    }
    // YouTube's page asks a second time when its loader leaves the screen and returns
    // while it waits. It would show the videos twice, so it then gets only the way on.
    const again = page.result && !page.signal.aborted;
    if (!again) page.signal = request.signal;
    page.result ||= (async () => {
      const headers = new Headers(request.headers);
      headers.delete("content-encoding");
      const { json, at, keys } = await readOn(page, async (continuation) => {
        const response = await ask(request.url, { method: "POST", credentials: "include", headers, body: JSON.stringify({ ...body, continuation }) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      });
      complete(json, at, keys);
      return json;
    })();
    try {
      const json = await page.result;
      if (!again) return Response.json(json);
      const copy = structuredClone(json);
      const list = listOf(copy) || [];
      list.splice(0, list.length, ...list.filter((item) => item.continuationItemRenderer));
      return Response.json(copy);
    } catch (error) {
      page.result = null; // The next request tries anew.
      throw error;
    }
  }

  window.fetch = async function fetch(input) {
    // The address bar changes only after the History has been requested, so it cannot be checked here.
    if (input instanceof Request && input.method === "POST" && input.url.includes("/youtubei/v1/browse?")) {
      try {
        const response = await answer(input);
        if (response) return response;
      } catch (error) {
        console.warn("Unfinished Dashboard:", error);
      }
    }
    return ask.apply(this, arguments);
  };

  // When the History is opened directly, its first page is part of the document.
  if (location.pathname === "/feed/history" && !location.search) {
    let data;
    Object.defineProperty(window, "ytInitialData", {
      configurable: true,
      get: () => data,
      set(value) {
        data = value;
        try {
          complete(value, Date.now() / 1000);
        } catch (error) {
          console.warn("Unfinished Dashboard:", error);
        }
      }
    });
  }
})();
