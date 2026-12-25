# YouTube Unfinished Dashboard

A Chrome and Edge extension that finds every video you started on YouTube and never finished. Press one button and it reads your entire watch history, back to the first entry, then shows what is left to watch and opens each video where you stopped. Videos you no longer care about can be marked as watched on YouTube itself. It also keeps the progress bar of every video you have watched, and shows it on YouTube after YouTube has dropped it.

![Recording of the extension: one press of Scan History fills the list, then a video is marked as watched and the list is searched](docs/images/demo.webp)

<sub>The recording and the screenshots below show the real extension reading a sample history of Blender open films and NASA videos.</sub>

## What it does

- **One button.** There are no scan modes. A scan always covers the whole history.
- **Fast.** In our measurement a scan took about 5 seconds per 10,000 history entries. Reading the same history one page at a time took about 68 seconds per 10,000.
- **No History tab.** The extension requests the data directly, so nothing has to stay open, scroll or load thumbnails. You can switch tabs, minimise the window or close the dashboard while a scan runs.
- **Exact positions.** Links carry the second at which you stopped, and each card shows the time left.
- **Always current.** When you come back to the dashboard after watching something, it reads the newest part of your history, usually a single request. Finished videos disappear and positions are updated without another scan.
- **Progress bars that stay.** YouTube forgets how far you watched a video after about a year. The extension notes the bar of every video in your history and keeps drawing it on YouTube's own pages: home, search, channels and History.
- **A History page without a dead end.** YouTube's History page sometimes stops loading although older videos exist. With the extension installed it goes on.
- **Nothing is lost along the way.** Results are saved during the scan. A failed, stopped or incomplete scan never deletes videos already on your list.

## Install

Requires Chrome, Edge or another Chromium browser, version 123 or later.

1. Download `youtube-unfinished-dashboard-x.y.z.zip` from the [latest release](https://github.com/KazinMintori/Youtube-Unfinished-Dashboard/releases/latest) and extract it to a folder you will keep.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder that contains `manifest.json`.

**To update,** replace the files in the same folder and press the reload arrow on the extension's card, then reload the YouTube tabs that are open. The browser ties your list to the folder's location, so if you want to move the folder, use **Save a backup** first and **Load a backup** afterwards. Lists and backups from version 2 are carried over.

## Use

Sign in to YouTube, click the extension's toolbar icon, and press **Scan History**. Videos appear while the scan is running.

![Searching the list for "moon", sorted by least time left](docs/images/search.webp)

Search by title or channel, and sort by most recently watched, least time left, furthest along or title. The groups above the list narrow it down:

| Group | Contents |
| --- | --- |
| Just started | Less than 5% watched |
| In progress | From 5% up to 90% watched |
| Almost done | 90% watched or more |
| Members only | Unfinished videos that the channel has since limited to its members. They also carry a label in the other groups. |
| Not in History | On your list, but no longer in your YouTube history. Only a complete scan can move a video here. |
| Removed | Videos you took off the list. They come back only if you watch more of them. |

Each card has two buttons:

- **✓ marks the video as watched on YouTube.** The red bar in your YouTube history becomes full. You have five seconds to undo it, and after that the old position is gone. The extension then checks your history and reports success only when the bar there really is full. Most videos take a few seconds. For songs, YouTube counts only time that has really passed, so the extension reports the viewing in the background for the length of the song, and the card shows the time left. You can close the dashboard meanwhile, but not the browser. This happens only with videos of up to 30 minutes. Longer ones never have to run in full. Videos longer than 24 hours cannot be marked, because YouTube records only their first 24 hours.
- **× removes the video from this list** and changes nothing on YouTube. It can be undone from the message that follows, or later from the Removed group.

![A removed video with the option to undo](docs/images/undo.webp)

### Progress bars on YouTube

After the first scan, thumbnails on YouTube show a bar for every video in your history:

| Bar | Meaning |
| --- | --- |
| YouTube's own | YouTube still knows the position. The extension leaves it alone and notes its value. |
| Red up to a point, then grey | YouTube has forgotten the position. The extension shows the last one it noted. |
| Red dashes over the full width | You have watched the video, but YouTube had already forgotten how far before the extension was installed. |

![Thumbnails of NASA's channel on YouTube with bars at 50%, 100%, 10% and 72%, and dashed ones](docs/images/bars.webp)

<sub>The real extension on NASA's channel page, with sample values.</sub>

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

Memory was measured in Chrome with a simulated history of 40,000 videos. The extension's background process used at most 27 MB of JavaScript memory during the scan and under 1 MB after it.

</details>

## Limits

- YouTube keeps playback positions for about a year. An older unfinished video can be listed only if YouTube still reports its position, or if an earlier scan saved it.
- A members-only video can be marked as watched only if your account can open it. For other videos YouTube issues no address to report to, and the extension says so.
- If your watch history is paused, YouTube records nothing, so videos cannot be marked as watched.
- Marking a video as watched adds one viewing and moves the video to the top of your YouTube history, as watching it would. If YouTube does not record it, the extension tries once more and then gives up.
- Shorts are left out because YouTube stores no position for them.
- YouTube has no public interface for watch history. The extension uses the one YouTube's own website uses, which may change without notice. If that happens, scans report an error and your list stays as it is.
- If watch history is turned off in your Google account, there is nothing to read for that period.

## Privacy and permissions

Your list is stored in your browser and nowhere else. The extension has no server, no analytics and no third-party code. It contacts `www.youtube.com` for your history and `i.ytimg.com`, YouTube's image host, for thumbnails. It changes something in your account only when you press ✓. On YouTube's pages it reads which videos the thumbnails belong to, draws the bars, and helps the History page to load.

| Permission | Why it is needed |
| --- | --- |
| Access to `www.youtube.com` | To request your watch history, to draw the progress bars and keep the History page loading, and, when you press ✓, to report a video as watched |
| `cookies` | YouTube expects each history request to be signed with a value from your sign-in cookie. The extension reads that cookie, computes the signature and sends it only to `www.youtube.com`. The cookie is never stored. |
| `declarativeNetRequestWithHostAccess` | YouTube refuses requests that come from an extension's address. This sets the `Origin` header on the extension's own requests and affects no others. |
| `alarms` | To resume work that the browser interrupted |
| `storage` | To keep your list, the progress bars and your settings |

A backup file contains your list and the IDs of all videos you have watched, so treat it as you would your watch history.

## Development

There is no build step. The source folder is the extension.

| File | Purpose |
| --- | --- |
| `cursor.js` | Reading and writing YouTube's tokens |
| `history.js` | Page parsing and the parallel reader |
| `library.js` | Rules for adding, updating, removing and importing videos |
| `background.js` | Sign-in, requests, retries, updates and saving |
| `history-page.js` | Runs in YouTube's page and keeps the History loading |
| `bars.js`, `bars.css` | Draw the progress bars on YouTube |
| `dashboard.html`, `dashboard.js`, `styles.css`, `theme.js`, `i18n.js` | The page |

```sh
npm test                               # unit tests, Node 22 or later
npm install --no-save puppeteer        # once, for the browser tests
node tests/browser.mjs [browser path]  # the real extension against a simulated YouTube
```

The browser tests need `openssl` on the path. They cover a full scan, YouTube's own pages with bars and a History that ends early, scanning with the dashboard hidden, minimised or closed, marking videos as watched, updates after watching, server errors, dropped connections, stopping, signing out, the browser ending the background process, and data from version 2. `scripts/screenshots.mjs` regenerates the images on this page, and `scripts/build-zip.ps1` builds the release file.

## License and credits

[MIT](LICENSE). This project is not affiliated with YouTube, Google, Blender or NASA.

The sample videos in the images are open films by [Blender Studio](https://studio.blender.org/films/) and videos by [NASA](https://www.youtube.com/@NASA). Their titles and thumbnails belong to their owners.
