# YouTube Unfinished Dashboard

[![Manifest V3](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Version](https://img.shields.io/badge/version-2.1.4-green.svg)](https://github.com/KazinMintori/Youtube-Unfinished-Dashboard/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Privacy Friendly](https://img.shields.io/badge/Privacy-100%25%20Local-success.svg)](#privacy--security)
[![Multi-language](https://img.shields.io/badge/Languages-EN%20%7C%20VI%20%7C%20ES%20%7C%20JA-orange.svg)](#languages)

> **English:** A lightweight, high-performance, and privacy-first Chrome Extension that scans your YouTube Watch History to collect and organize unfinished videos in a dedicated local dashboard.
>
> **Tiếng Việt:** Tiện ích mở rộng Chrome nhẹ, mượt và bảo mật 100%, tự động quét Lịch sử xem YouTube để tìm những video bạn đang xem dở và quản lý chúng trong một bảng điều khiển (Dashboard) riêng biệt.

---

## Languages / Ngôn ngữ

- [English Documentation](#english-documentation)
  - [Key Features](#key-features)
  - [Installation Guide](#installation-guide)
  - [How to Use](#how-to-use)
  - [Reliability & Architecture](#reliability--architecture)
  - [Privacy & Security](#privacy--security)
- [Hướng dẫn Tiếng Việt](#hướng-dẫn-tiếng-việt)
  - [Tính năng nổi bật](#tính-năng-nổi-bật)
  - [Hướng dẫn cài đặt (2 cách)](#hướng-dẫn-cài-đặt)
  - [Cách sử dụng](#cách-sử-dụng)
  - [Chính sách bảo mật](#quyền-riêng-tư--bảo-mật)

---

<a name="english-documentation"></a>
## English Documentation

### Key Features

- **Smart Watch History Scanner**: Inspects YouTube Watch History, identifies unfinished videos by detecting progress bars, and extracts accurate progress percentages.
- **Dedicated Local Dashboard**: Clean, responsive tab showcasing all your unfinished videos with thumbnails, channel names, watch progress, and remaining time.
- **Real-time Live Batches**: Discovered videos appear on your dashboard in real-time as the scan progresses.
- **Search & Multi-criteria Sorting**:
  - Filter by title or channel name.
  - Sort by: *Recently found*, *Closest to finished*, *Just started*, or *By title*.
- **Built-in Multilingual Support**: English, Tiếng Việt (Vietnamese), Español (Spanish), and 日本語 (Japanese).
- **History Deletion Cleanup**: After a complete history scan, videos removed from YouTube Watch History are removed from the dashboard too.
- **Zero Telemetry / 100% Offline Privacy**: All metadata stays inside your browser (`chrome.storage.local`). Nothing is ever sent to third-party servers.

---

### Installation Guide

You can install this extension using either the pre-built ZIP package (recommended for end users) or by cloning the source code.

#### Option 1: Install from Release ZIP (Recommended)

1. Go to the [**Releases**](../../releases) page of this repository.
2. Download the latest `youtube-unfinished-dashboard-x.x.x.zip` file.
3. Extract the ZIP file into a folder on your computer.
4. Open Google Chrome (or any Chromium browser such as Edge, Brave, Opera, Cốc Cốc) and navigate to:
   ```
   chrome://extensions
   ```
5. In the top-right corner, toggle on **Developer mode**.
6. Click the **Load unpacked** button (top-left).
7. Select the extracted folder containing `manifest.json`.
8. The extension icon will now appear in your browser toolbar! (Pin it for easy access).

#### Option 2: Clone or Download Source Code

```bash
# Clone the repository
git clone https://github.com/KazinMintori/Youtube-Unfinished-Dashboard.git

# Or click "Code" -> "Download ZIP" on GitHub and extract it
```
Then follow steps 4-8 above to **Load unpacked** pointing directly to the project folder.

---

### How to Use

1. Click the **Unfinished** extension icon in your browser toolbar.
2. Click **Scan**:
   - The extension will automatically open (or switch to) your YouTube Watch History tab in the background.
   - It starts a complete scan from the top of your history every time.
3. Click **Open dashboard ->** in the popup:
   - Browse all unfinished videos found so far.
   - Click any thumbnail or title to resume watching directly from where you left off on YouTube.
   - Remove videos from the current results using the remove button. If they are still unfinished, the next scan will find them again.
4. Click **Stop** anytime to end the current scan. The next click on **Scan** starts a new complete scan from the top.
5. After a complete scan, videos deleted from YouTube Watch History are automatically removed from the dashboard.

---

### Reliability & Architecture

- **Reset / ↶**: A small curved-arrow icon beside the privacy text in the popup footer opens a confirmation. It has no surrounding card, background or border. Reset stops the scan, reloads History tabs, and deletes all extension data and preferences. YouTube Watch History is preserved.
- **Responsive cancellation**: Stop remains available while saving. A second click forces cancellation. A persistent browser alarm backs up the short Stop timeout if the worker sleeps; Chrome may delay alarms.
- **Bounded loading**: A scan saves partial results after 90 seconds without new video IDs, even if a loader is stuck or the page cannot reach the bottom. Scans also stop at 50,000 IDs; click Scan to start a fresh scan.
- **Original scan cadence**: After a DOM mutation, collect after the original 200 ms settling delay instead of enforcing a one-second minimum. Live updates use the original 1.5-second interval and checkpoints the original 4-second interval. Loading/continuation checks, bounded stall handling and Stop protections remain active.
- **Reduced work and storage**: Unchanged cards use a weak cache; card processing yields only after 12 ms of main-thread work, instead of inserting a delay for every 40 cached cards. Recovery stores IDs rather than another copy of all video metadata. Dashboard initially renders 60 cards, with a Show more button.
- **Session ownership**: The background worker serializes scan writes and rejects stale sessions after Stop or Reset.

- **Automatic Continuation**: Remembers scan checkpoints. Browser freeze, tab discard, browser restart, or wake from sleep are detected and recovered gracefully.
- **Fresh Manual Scans**: Every click on **Scan** starts again from the top and clears temporary dismissals from the previous result set.
- **Completed Video Cleanup**: As videos are rescanned, stale dashboard entries are removed and only videos that are still unfinished are added back.
- **Background Scan Protection**: Active scans display a `SCAN` toolbar badge, set `autoDiscardable=false`, and hold a dedicated Web Lock where supported to reduce automatic tab freezing. Hidden-page delays use background worker timers to avoid intensive page timer throttling. Protection is restored after worker restart or switching tabs. If Chrome still freezes the tab, the watchdog reloads it and continues from a checkpoint, with bounded retries and no focus stealing.
- **Temporary Keep Awake**: The `power` permission keeps the system awake only during an active scan while allowing the display to turn off. Stop, completion, reset, closing the History tab or navigating away releases the request and clears the badge. Manual sleep, browser shutdown, crashes and browser policies can still interrupt scanning.
- **Atomic Storage Commits**: Updates local storage efficiently without redundant I/O cycles.
- **Completed Marker**: Deletes heavy intermediate recovery snapshots upon reaching the bottom of history, maintaining high performance and minimal memory footprint.

---

### Privacy & Security

- **No Remote Servers**: Runs 100% locally.
- **No External Dependencies**: Vanilla JavaScript, zero external CDN scripts or trackers.
- **Permissions Explained**:
  - `storage`: Saves your unfinished video list and preferences locally in `chrome.storage.local`.
  - `tabs`: Navigates to YouTube Watch History and manages the dashboard tab.
  - `alarms`: Wakes the background watchdog to check progress and recover stalled scans.
  - `power`: Temporarily prevents idle system sleep during a scan; released when the scan ends. The screen may still turn off.
  - `host_permissions` (`https://www.youtube.com/*`): Required exclusively to read your watch history page in the active tab.

---

<a name="hướng-dẫn-tiếng-việt"></a>
## Hướng dẫn Tiếng Việt

### Tính năng nổi bật

- **Duyệt Lịch sử YouTube thông minh**: Tự động phát hiện các video chưa xem xong (có thanh tiến trình đỏ) trên trang Lịch sử YouTube (`youtube.com/feed/history`).
- **Bảng điều khiển (Dashboard) trực quan**: Hiển thị danh sách video kèm ảnh bìa thumbnail, kênh, thời lượng còn lại và thanh % đã xem.
- **Cập nhật trực tiếp theo thời gian thực**: Video tìm thấy sẽ xuất hiện ngay trên Dashboard mà không cần chờ quét xong toàn bộ.
- **Tìm kiếm & Bộ lọc linh hoạt**:
  - Tìm kiếm nhanh theo tên video hoặc tên kênh.
  - Sắp xếp theo: *Mới tìm thấy*, *Sắp xem xong*, *Mới bắt đầu xem*, *Theo tiêu đề (A-Z)*.
- **Khả năng tự hồi phục & lưu vị trí**: Tự động ghi nhớ vị trí đã quét để phục hồi khi trình duyệt khởi động lại hoặc tab bị gián đoạn. Bấm Quét thủ công luôn bắt đầu lại từ đầu.
- **Tự động dọn video đã xóa**: Sau khi quét đầy đủ Lịch sử xem, video không còn trong YouTube Watch History cũng sẽ được xóa khỏi Dashboard.
- **Bảo mật tuyệt đối**: Dữ liệu lưu 100% trên máy của bạn (`chrome.storage.local`), không gửi bất kỳ dữ liệu nào ra máy chủ bên ngoài.

---

### Hướng dẫn cài đặt

Bạn có thể cài đặt bằng **File ZIP** (khuyên dùng) hoặc từ **mã nguồn GitHub**.

#### Cách 1: Tải file ZIP từ mục Releases (Đơn giản nhất)

1. Vào mục [**Releases**](../../releases) của repository này.
2. Tải file `youtube-unfinished-dashboard-x.x.x.zip` mới nhất về máy tính.
3. Giải nén file `.zip` vào một thư mục (ví dụ: `C:\youtube-unfinished-dashboard`).
4. Mở trình duyệt Chrome (hoặc Edge, Cốc Cốc, Brave) và gõ vào thanh địa chỉ:
   ```
   chrome://extensions
   ```
5. Bật công tắc **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên bên phải.
6. Nhấp vào nút **Tải tiện ích đã giải nén (Load unpacked)** ở góc trên bên trái.
7. Chọn thư mục mà bạn vừa giải nén (thư mục chứa file `manifest.json`).
8. Hoàn tất! Biểu tượng của tiện ích sẽ xuất hiện trên thanh công cụ của trình duyệt (hãy ghim icon lên để tiện dùng).

#### Cách 2: Tải hoặc Clone mã nguồn

```bash
git clone https://github.com/KazinMintori/Youtube-Unfinished-Dashboard.git
```
Hoặc bấm nút xanh **Code** trên GitHub -> chọn **Download ZIP**, sau đó thực hiện theo các bước 4 - 8 như ở Cách 1.

---

### Cách sử dụng

1. Bấm vào biểu tượng extension trên thanh công cụ trình duyệt.
2. Bấm nút **Scan** (Quét):
   - Tiện ích sẽ mở trang Lịch sử xem YouTube trong một tab ngầm và luôn quét đầy đủ lại từ đầu để tìm các video chưa xem xong.
3. Bấm **Open dashboard ->** (Mở bảng điều khiển):
   - Xem danh sách video đang xem dở.
   - Nhấp vào video để mở lại và xem tiếp đúng đoạn đang dừng.
   - Nhấn nút xoá (x) để ẩn video khỏi kết quả hiện tại. Nếu video vẫn chưa xem xong, lần quét tiếp theo sẽ tìm thấy video đó trở lại.
4. Bạn có thể bấm **Stop** bất cứ lúc nào để kết thúc lượt quét hiện tại. Lần bấm **Scan** tiếp theo sẽ quét đầy đủ lại từ đầu.
5. Sau khi quét đầy đủ, các video đã xem xong sẽ tự động được loại khỏi Dashboard.
6. Nếu video đã bị xóa khỏi Lịch sử xem YouTube, video đó cũng sẽ tự động được loại khỏi Dashboard sau lượt quét đầy đủ.
7. Nút mũi tên cong **Đặt lại extension** nằm cạnh dòng riêng tư ở chân popup, chỉ có biểu tượng, không nền hoặc viền bao quanh. Sau khi xác nhận, tiện ích dừng quét, tải lại tab Lịch sử và xóa toàn bộ video, tiến trình, cài đặt của extension. Lịch sử YouTube không bị xóa.
8. Khi đang dừng hoặc lưu mà bị kẹt, bấm **Buộc dừng** để ngắt. Nếu 90 giây không tìm thấy video mới, lượt quét sẽ kết thúc và giữ kết quả một phần. Dashboard hiển thị 60 thẻ mỗi đợt; bấm **Xem thêm** để xem tiếp.
9. Khi quét, biểu tượng extension có nhãn **SCAN**. Tab Lịch sử được đánh dấu không tự giải phóng bộ nhớ, giữ Web Lock khi được hỗ trợ và dùng bộ hẹn giờ nền khi chuyển tab. Quyền `power` giữ máy hoạt động trong lượt quét, vẫn cho phép tắt màn hình; sẽ tự nhả khi dừng/kết thúc. Nếu tab vẫn bị đóng băng, tiện ích tự tải lại để tiếp tục từ checkpoint mà không giành focus. Chủ động cho máy ngủ hoặc đóng trình duyệt vẫn có thể gián đoạn lượt quét.
10. Bản 2.2.2 khôi phục nhịp dò của bản cũ: chờ ổn định 200 ms sau thay đổi DOM, cập nhật kết quả mỗi 1,5 giây và checkpoint mỗi 4 giây. Bỏ giới hạn chờ ít nhất 1 giây và các lần nghỉ sau mỗi 40 thẻ đã đọc. Reset, Buộc dừng, bảo vệ quét nền và kiểm tra tải còn được giữ nguyên.

---

### Quyền riêng tư & Bảo mật

- **Không gửi dữ liệu ra ngoài**: Hoàn toàn không có máy chủ backend, không tracking, không thu thập dữ liệu cá nhân.
- **Lưu trữ hoàn toàn cục bộ**: Toàn bộ danh sách video, trạng thái quét và ngôn ngữ được lưu trong bộ nhớ máy tính thông qua `chrome.storage.local`.

---

## Development & Packaging

Run the dependency-free regression suite with `node --test tests/*.test.js`. It covers cancellation, reset, stale writes, offline Stop, perpetual loading, recovery, card caching and progress extraction. These mocks do not replace checking the extension against a signed-in YouTube account. YouTube's own History DOM still grows as it loads; these changes reduce extension work and duplicate data but do not virtualize YouTube's page.

Optional UI smoke check: `node scripts/ui-smoke.cjs` (requires Puppeteer and its browser). This uses local fixtures, blocks remote requests, and checks reset/cancel plus pagination and searching across 2,000 videos.

Optional scanner comparison: `node scripts/scanner-benchmark.cjs` (requires Puppeteer, its browser and Git tags `v2.1.4`/`v2.2.1`). It compares the original scanner, 2.2.1 and the working tree on a local 5,000-card fixture, measuring repeated collection and five post-mutation settling waits. It does not measure YouTube network speed or real-account scan duration.

To create a clean release ZIP package locally, run:

```powershell
# In PowerShell:
.\scripts\build-zip.ps1
```

The output zip will be placed in the `dist/` directory, ready to be uploaded to GitHub Releases.

---

## License

Distributed under the [MIT License](LICENSE).
