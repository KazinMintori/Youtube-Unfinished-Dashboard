# YouTube Unfinished Dashboard

A Chrome and Edge extension for finding unfinished YouTube videos and opening them where you stopped. Scan History reads as far back as YouTube allows. All history also includes completed videos, Shorts and older entries imported from Google Takeout. The dashboard only confirms a new mark as watched when YouTube History reports 100%.

![Recording of the extension: one press of Scan History fills the list, then a video is marked as watched and the list is searched](docs/images/demo.webp)

<sub>The recording and the screenshots below show the real extension reading a sample history of Blender open films and NASA videos.</sub>

## What it does

- **One button.** There are no scan modes. A scan always covers the whole history.
- **Fast.** In our measurement a scan took about 5 seconds per 10,000 history entries. Reading the same history one page at a time took about 68 seconds per 10,000.
- **No History tab.** The extension requests the data directly, so nothing has to stay open, scroll or load thumbnails. You can switch tabs, minimise the window or close the dashboard while a scan runs.
- **Exact positions.** Links carry the second at which you stopped, and each card shows the time left.
- **Always current.** When you come back to the dashboard after watching something, it reads the newest part of your history, usually a single request. Finished videos disappear and positions are updated without another scan.
- **Saved positions.** The extension keeps the last percentage it saw when YouTube stops returning a position. Saved positions belong to the browser profile. They do not change what YouTube remembers on your phone or TV.
- **A History page without a dead end.** YouTube's History page sometimes stops loading although older videos exist. With the extension installed it goes on.
- **Nothing is lost along the way.** Results are saved during the scan. A failed, stopped or incomplete scan never deletes videos already on your list.

## Install

Requires Chrome, Edge or another Chromium browser, version 123 or later.

1. Download `youtube-unfinished-dashboard-x.y.z.zip` from the [latest release](https://github.com/KazinMintori/Youtube-Unfinished-Dashboard/releases/latest) and extract it to a folder you will keep.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder that contains `manifest.json`.

**To update,** replace the files in the same folder and press the reload arrow on the extension's card. Reopen the dashboard and reload any YouTube tabs. The browser ties your list to the folder's location. To move it, use **Save a backup** first and **Load backup or Takeout** afterwards. Lists and backups from version 2 are carried over. Scan once after updating to fill in titles for previously saved bars.

## Use

Sign in to YouTube, click the extension's toolbar icon, and press **Scan History**. Videos appear while the scan is running.

![Searching the list for "moon", sorted by least time left](docs/images/search.webp)

Search by title, channel or video ID. Sort by most recent, oldest, least time left, furthest along or title.

| Group | Contents |
| --- | --- |
| Unfinished | Videos with a known position below 100% that are still on your list |
| All history | All saved video IDs, including finished videos and entries with unknown progress. Filters separate these groups and show members-only videos, Shorts and videos found only in Takeout. |
| Just started | Less than 5% watched |
| In progress | From 5% up to 90% watched |
| Almost done | 90% watched or more |
| Members only | Unfinished videos that the channel has since limited to its members. They also carry a label in the other groups. |
| Not in History | On your list, but no longer in your YouTube history. Only a complete scan can move a video here. |
| Removed | Videos you took off the list. They come back only if you watch more of them. |

### Marking a video as watched

- **✓** checks YouTube History while you have 1.5 seconds to **Undo**. **Shift + click ✓** skips that delay, as does **Send now**. Both still check History before sending a viewing report. A new viewing can change your position, move the video up in History and affect recommendations. **Stop** cancels pending work. It cannot reverse reports already received.
- **Checking YouTube** means the extension is waiting for a full bar on the matching video ID. A successful HTTP response alone never counts. If the check times out, the video stays on the list. A later scan can still confirm it.
- **The clock** opens a search in [YouTube History](https://www.youtube.com/feed/history). The extension outlines thumbnails with the exact video ID and hides its own saved bars in that view. It appears in **All history**.
- **The bin** appears on members-only videos, which cannot be marked as watched without a membership. After you confirm, the extension uses YouTube's own **Remove from watch history** for that one video, then reads your History again to check that it is gone. YouTube deletes every viewing of the video together with its progress bar, and this cannot be undone. Nothing else in your account is ever deleted.
- **×** hides the video from the unfinished list. Restore it with **Undo** or from **Removed**.

![A removed video with the option to undo](docs/images/undo.webp)

### Add older videos from Google Takeout

1. In [Google Takeout](https://takeout.google.com/settings/takeout/custom/youtube), select **YouTube and YouTube Music**. Choose only **History** and change its format to **JSON**. Request a one-time export.
2. In **Settings → Load backup or Takeout**, choose the downloaded ZIP or its extracted `watch-history.json`. The importer reads the watch file locally, skips searches and collapses repeat visits by video ID. It never starts a viewing.
3. Open **All history**. Use **Google Takeout only** to find additional videos. Open a card to watch it, or select ✓ on an eligible video to request a new mark on YouTube. Use **Oldest first** to begin at the other end of the list.

**Progress unknown** means neither source supplied a usable position. Google activity records a visit and its time. It does not establish completion. **Saved at** labels a percentage retained from an earlier scan or backup. Importing a file cannot put a missing bar back on YouTube's servers.

When a title is missing, the dashboard looks for a previously saved name, then asks YouTube for public metadata as the card comes into view. The request uses the video ID without cookies or playback. If a private or deleted video has no title in either source, its card says **Title unavailable** and still shows the ID.

### Progress bars on YouTube

On YouTube pages in a browser with the extension, thumbnails can show these bars.

| Bar | Meaning |
| --- | --- |
| YouTube's own | YouTube still knows the position. The extension leaves it alone and notes its value. |
| Red with a pink tip, then grey | The extension shows the last saved position when YouTube no longer draws a bar. Like YouTube, the display starts at 10% for very short visits. The dashboard preserves the measured percentage. |
| Grey track with no coloured segment | The video is in History, but no position has been recorded. |

![Thumbnails of NASA's channel on YouTube with bars at 50%, 100%, 10% and 72%, and dashed ones](docs/images/bars.webp)

<sub>Version 3.1.0 on NASA's channel page. The current version uses a grey track instead of dashes for unknown positions.</sub>

New bars are noted during scans, whenever the dashboard is open, and about once an hour while you use YouTube. To see the bars in another browser or on another computer, install the extension there and load a backup from **Settings**. The YouTube apps for phones and televisions cannot be extended, so they show only what YouTube itself still knows.

**Settings** holds the theme (black and red, dark, or light), the language (English, Vietnamese, Spanish or Japanese), backups, and a button that deletes everything the extension has stored.

![The Settings window with three themes](docs/images/settings.webp)

## How a scan works

YouTube serves the history in pages of about 150 entries, and each page ends with a token for the next one. Followed literally, those tokens allow only one request at a time, at roughly 0.7 seconds each.

The token turns out to hold nothing but a timestamp: "continue from this moment". The extension can therefore write its own tokens and start reading at many points in time at once.

![Diagram: 24 pages read in 24 steps one after another, or in 6 steps when several stretches are read together](docs/images/parallel-reading.svg)

1. The first page gives the starting token. The rest of the history is cut at three months, six months, one year, two years and so on, back to 2005, because its length is not known in advance.
2. Twelve requests run at a time. When one stretch is finished, the free slot takes over half of whichever stretch has the most left to read.
3. Neighbouring stretches overlap by one second, so no entry can fall between them, and duplicates are merged by video ID.
4. YouTube counts every viewing towards the length of a page but shows each video once per day. When the same videos were opened many times, a page comes out short, and YouTube ends it without a token although older entries follow. The scan then finds the place to continue from by itself. The same method keeps YouTube's own History page loading.
5. At the end, the scan checks that no stretch stopped before the oldest entry found. If one did, the scan is reported as incomplete.

Each request asks only for the fields the dashboard needs, which reduces a page from about 3.2 MB to about 75 KB. Requests that fail are repeated with increasing pauses. If the browser shuts down the extension's background process during a scan, an alarm starts the scan again within about half a minute. If YouTube ever changes its token format, the extension follows YouTube's own tokens one by one, which is slower but still complete.

<details>
<summary>How these numbers were measured</summary>

Times and page sizes come from one real account with several years of history on a home connection in December 2026, using the reader in `history.js`. The parallel run found every video that the one-page-at-a-time run had found. Your times depend on your connection and on YouTube.

All history displays 60 cards per page. Its title index is stored in IndexedDB and loaded when opening that view or creating a backup.

</details>

## How a video is marked

YouTube's player reports a viewing as a series of watched stretches, together with the length of the video. The extension sends the same kind of reports to the addresses YouTube issued for that video, then reads your History until the bar is full.

| Video | What is reported |
| --- | --- |
| Up to 4 hours | Four stretches that cover the whole video. Usually confirmed within seconds. |
| 4 to 24 hours | One stretch per hour of video, because YouTube ignores very long stretches. Also takes seconds. |
| Over 24 hours | YouTube ignores every position after the first 24 hours, so the real end can never be reported. The percentage is worked out from the length in the report, so the extension reports one hour as the full length. A 103-hour video reached 100% this way with five requests. |
| Music, up to 30 minutes | YouTube counts only time that has really passed. The extension reports the song at once, then checks again until its length has gone by. You can close the dashboard, but not the browser. |

This was measured on one real account in December 2026, and the method for videos over 24 hours with a single video. YouTube does not document any of it.

## Limits

- YouTube can stop returning positions even with [auto-delete turned off](https://support.google.com/youtube/answer/95725). No permanent retention period or video count is guaranteed. [YouTube's progress bar](https://support.google.com/youtube/answer/7174115) can also take time to update.
- A members-only video can be marked as watched only if your account can open it. For other videos YouTube issues no address to report to, and the extension says so.
- If your watch history is paused, YouTube records nothing, so videos cannot be marked as watched.
- A click starts at most one playback session, and how it is reported depends on the video. See [How a video is marked](#how-a-video-is-marked). Live and upcoming streams are skipped.
- Shorts can be opened from All history. They lack a reliable completion bar, so the extension does not offer ✓ for known Shorts.
- YouTube has no public interface for watch history. The extension uses the one YouTube's own website uses, which may change without notice. If that happens, scans report an error and your list stays as it is.
- If watch history is turned off in your Google account, there is nothing to read for that period.

## Privacy and permissions

Your list is stored in your browser and nowhere else. The extension has no server, no analytics and no third-party code. It contacts `www.youtube.com` for your history and for missing titles, and `i.ytimg.com`, YouTube's image host, for thumbnails. It changes something in your account only when you press ✓, or confirm removing a members-only video. On YouTube's pages it reads which videos the thumbnails belong to, draws the bars, and helps the History page to load.

| Permission | Why it is needed |
| --- | --- |
| Access to `www.youtube.com` | To request your watch history, to draw the progress bars and keep the History page loading, and, when you ask for it, to report a video as watched or remove one from your History |
| `cookies` | YouTube expects each history request to be signed with a value from your sign-in cookie. The extension reads that cookie, computes the signature and sends it only to `www.youtube.com`. The cookie is never stored. |
| `declarativeNetRequestWithHostAccess` | YouTube refuses requests that come from an extension's address. This sets the `Origin` header on the extension's own requests and affects no others. |
| `alarms` | To resume work that the browser interrupted |
| `storage` | To keep your list, the progress bars and your settings |
| `unlimitedStorage` | To keep large histories when the unfinished list and positions together exceed Chrome's default 10 MB local storage quota |

A backup includes titles, channels, video IDs, dates and positions, including entries imported from Takeout. Keep it private. **Delete all data** clears the extension's local copy, including the title index. It leaves the YouTube account untouched.

## Development

There is no build step. The source folder is the extension.

| File | Purpose |
| --- | --- |
| `cursor.js` | Reading and writing YouTube's tokens |
| `history.js` | Page parsing and the parallel reader |
| `library.js` | Rules for adding, updating, removing and importing videos |
| `archive.js` | Title index, merging old positions and importing Takeout ZIP and JSON files |
| `marking.js` | Sign-in, requests, retries and marking a video as watched |
| `background.js` | Scans, updates, running jobs and saving |
| `history-page.js` | Runs in YouTube's page and keeps the History loading |
| `bars.js`, `bars.css` | Draw the progress bars on YouTube |
| `dashboard.html`, `dashboard.js`, `styles.css`, `theme.js`, `i18n.js` | The page |

```sh
npm test                               # unit tests, Node 22 or later
npm install --no-save puppeteer        # once, for the browser tests
node tests/browser.mjs [browser path]  # the real extension against a simulated YouTube
```

The browser tests need `openssl` on the path. They cover a full scan, YouTube's own pages with bars and a History that ends early, scanning with the dashboard hidden, minimised or closed, marking videos of every length as watched, importing from Takeout, updates after watching, server errors, dropped connections, stopping, signing out, the browser ending the background process, and data from version 2. `scripts/screenshots.mjs` regenerates the images on this page, and `scripts/build-zip.ps1` builds the release file.

## License and credits

[MIT](LICENSE). This project is not affiliated with YouTube, Google, Blender or NASA.

The sample videos in the images are open films by [Blender Studio](https://studio.blender.org/films/) and videos by [NASA](https://www.youtube.com/@NASA). Their titles and thumbnails belong to their owners.
