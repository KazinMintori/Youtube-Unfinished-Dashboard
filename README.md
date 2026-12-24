# YouTube Unfinished Dashboard

[![Manifest V3](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Version](https://img.shields.io/badge/version-2.2.4-green.svg)](https://github.com/KazinMintori/Youtube-Unfinished-Dashboard/releases)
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
- **Preserved Scan Results**: Each scan updates the videos it actually reads. Previously saved videos stay on the dashboard until their watch progress is confirmed or you remove them.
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
2. Choose a scan mode. The extension uses a YouTube Watch History tab or opens one in the background.
   - **Scan recent videos** reads the first batch YouTube loads and keeps older saved results. It refreshes a reused History tab so earlier pages do not accumulate.
   - **Scan all history** starts at the top and asks YouTube for older batches. Use it to build the initial library or recheck older videos.
3. Click **Open dashboard ->** in the popup:
   - Browse all unfinished videos found so far.
   - Click any thumbnail or title to resume watching directly from where you left off on YouTube.
   - Remove videos from the current results using the remove button. If they are still unfinished, the next scan will find them again.
4. Click **Stop** anytime to end the current scan. Either scan mode starts a new scan from the top.
5. Use **Restore from backup** on the dashboard to merge a local backup into your list. Current entries take priority over older copies.

---

### Reliability & Architecture

- **Reset / ↶**: A small curved-arrow icon beside the privacy text in the popup footer opens a confirmation. It has no surrounding card, background or border. Reset stops the scan, reloads History tabs, and deletes all extension data and preferences. YouTube Watch History is preserved.
- **Responsive cancellation**: Stop remains available while saving. A second click forces cancellation. A persistent browser alarm backs up the short Stop timeout if the worker sleeps; Chrome may delay alarms.
- **Loading recovery**: If History needs more items and makes no progress after 30 seconds in the background, the scan saves a checkpoint and shows `WAIT`. It continues when more videos arrive or when you open the History tab. The popup has an **Open History to continue** button. A visible History tab that makes no progress for 90 seconds saves partial results. The scan also saves partial results at 50,000 IDs and reports the limit.
- **Reduced work and storage**: Unchanged cards use a weak cache; card processing yields only after 12 ms of main-thread work, instead of inserting a delay for every 40 cached cards. Recovery stores IDs rather than another copy of all video metadata. Dashboard initially renders 60 cards, with a Show more button.
- **Session ownership**: The background worker serializes scan writes and rejects stale sessions after Stop or Reset.

- **Automatic Continuation**: Remembers scan checkpoints. Browser freeze, tab discard, browser restart, or wake from sleep are detected and recovered gracefully.
- **Fresh Manual Scans**: Both scan modes start again from the top and clear temporary dismissals from the previous result set.
- **Completed Video Cleanup**: A readable progress value outside the unfinished range removes that video's saved entry. Unseen and unreadable entries retain their previous values. Saved videos identified as members only stay in the dashboard with a label, and keep their last saved progress if the new value is missing or outside the unfinished range.
- **Faster pagination**: The scanner wakes on History DOM changes and uses YouTube's visible load-more button early when the tab is hidden. It skips unchanged card collections during idle rounds.
- **Background scan protection**: Active scans display `SCAN`, set `autoDiscardable=false`, and hold a dedicated Web Lock where supported. The service worker handles scan delays across tab switches. If a tab stays frozen or is discarded, the watchdog can reload it and continue from a checkpoint. Recovery retries reset after the scan reaches new videos. The extension can wait for you to activate the tab when recovery keeps failing in the background.
- **Temporary keep awake**: The `power` permission prevents automatic system sleep while scanning and allows the display to turn off. The extension releases it while waiting for the History tab and when scanning ends. The badge shows the current state.
- **Incomplete progress data**: When a video card does not yet show readable watch progress, the scanner keeps the previous result for that video. A scan with no readable progress keeps the saved list and reports that condition.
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
- **Giữ danh sách giữa các lượt quét**: Video chưa được đọc lại vẫn có trong dashboard. Tiện ích cập nhật khi đọc được tiến độ và loại video có tiến độ nằm ngoài khoảng xem dở. Video đã lưu mà YouTube gắn nhãn hội viên vẫn hiện trong danh sách với thông báo **Hiện chỉ dành cho hội viên**. Nếu tiến độ mới bị thiếu hoặc nằm ngoài khoảng xem dở, tiện ích giữ phần trăm đã lưu.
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
2. Chọn chế độ quét.
   - **Quét gần đây** đọc đợt video đầu tiên YouTube tải. Kết quả cũ vẫn có trong dashboard.
   - **Quét toàn bộ** tải thêm từng đợt từ đầu Lịch sử. Dùng chế độ này để lập danh sách lần đầu hoặc kiểm tra lại video cũ.
3. Bấm **Open dashboard ->** (Mở bảng điều khiển):
   - Xem danh sách video đang xem dở.
   - Nhấp vào video để mở lại và xem tiếp đúng đoạn đang dừng.
   - Nhấn nút xoá (x) để ẩn video khỏi kết quả hiện tại. Nếu video vẫn chưa xem xong, lần quét tiếp theo sẽ tìm thấy video đó trở lại.
4. Bấm **Dừng** để kết thúc lượt quét hiện tại. Lần quét sau bắt đầu từ đầu Lịch sử với chế độ bạn chọn.
5. Sau khi quét đầy đủ, các video đã xem xong sẽ tự động được loại khỏi Dashboard.
6. Dùng **Khôi phục từ bản sao** trên dashboard để gộp tệp sao lưu cục bộ. Nếu video đã có, dashboard giữ bản hiện tại.
7. Nút mũi tên cong **Đặt lại extension** nằm cạnh dòng riêng tư ở chân popup, chỉ có biểu tượng, không nền hoặc viền bao quanh. Sau khi xác nhận, tiện ích dừng quét, tải lại tab Lịch sử và xóa toàn bộ video, tiến trình, cài đặt của extension. Lịch sử YouTube không bị xóa.
8. Nếu tab Lịch sử đang ở nền và 30 giây vẫn chưa tải thêm, tiện ích lưu tiến độ và hiện nhãn **WAIT**. Lượt quét tự tiếp tục khi có video mới hoặc khi bạn quay lại tab. Bạn cũng có thể bấm **Mở tab Lịch sử để tiếp tục** trong popup. Khi tab đang hiển thị mà vẫn kẹt 90 giây, tiện ích lưu kết quả một phần.
9. Nhãn **SCAN** cho biết lượt quét đang chạy. Nếu Chrome đóng băng tab kéo dài hoặc giải phóng tab khỏi bộ nhớ, tiện ích thử tải lại và tiếp tục từ tiến độ đã lưu. Quyền `power` giữ máy hoạt động trong lúc quét, vẫn cho phép tắt màn hình, và được nhả trong lúc chờ bạn mở tab hoặc khi lượt quét kết thúc.
10. Khi đang dừng hoặc lưu mà bị kẹt, bấm **Buộc dừng**. Nếu một thẻ video chưa hiện phần trăm đã xem, tiện ích giữ kết quả cũ của video đó. Dashboard hiển thị 60 thẻ mỗi đợt. Bấm **Xem thêm** để xem tiếp.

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
