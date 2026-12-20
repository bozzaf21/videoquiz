# EchoLine Lookup — Nhật ký kỹ thuật dịch phụ đề YouTube

File này ghi lại toàn bộ quá trình triển khai, lỗi đã gặp, nguyên nhân gốc và cách xử lý cho tính năng **phụ đề song ngữ YouTube** trong `c:\videoquiz\extension`. Mỗi lần sửa chữa tiếp theo sẽ cập nhật thêm vào cuối mục **Nhật ký thay đổi**.

---

## 1. Kiến trúc hiện tại

| Thành phần | File | Vai trò |
|---|---|---|
| Shared transcript parser | [src/shared/transcript.ts](file:///c:/videoquiz/extension/src/shared/transcript.ts) | Parse `json3` (dùng `tOffsetMs` từng từ), XML `<text>`, `srv3` `<p>`, làm sạch `[Music]`/`>>`, gộp câu thông minh: khoảng nghỉ `>= 0.65s`, ngưỡng mềm `11 từ / 70 ký tự` (ngắt tại dấu `, ; : —` hoặc trước từ nối `and/but/because/...`), ngưỡng cứng `20 từ / 120 ký tự` (lùi lại nếu rơi vào từ lơ lửng `the/a/to/of/...`). |
| Background worker | [src/background/index.ts](file:///c:/videoquiz/extension/src/background/index.ts) | - `TRANSLATE_BATCH`: gom 12 câu nối `\n` gửi **1 request duy nhất** tới Google Translate `client=gtx` (giảm ~90% request, tránh `429`), cache 600 câu; lỗi lệch dòng tự fallback dịch lẻ.<br>- `TRANSLATE`: dịch lẻ câu đơn (fallback MyMemory → Orange Pi Lite).<br>- `GET_YT_TRANSCRIPT`: gọi [transcript.ts](file:///c:/videoquiz/extension/src/background/transcript.ts). |
| Background transcript fetcher | [src/background/transcript.ts](file:///c:/videoquiz/extension/src/background/transcript.ts) | Gọi `GET <serverUrl>/api/videos/transcript?videoId=...` (Orange Pi Lite dùng Rust InnerTube `ANDROID`/`IOS`), fallback sang parse HTML trang `watch?v=...`. |
| YouTube Content Script | [src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts) | - Bắt `/api/timedtext?v=<videoId>&pot=...` bằng `PerformanceObserver` + `performance.getEntriesByType('resource')`.<br>- Ẩn phụ đề gốc YouTube bằng `HIDE_CLASS` (`opacity: 0; visibility: hidden`) ngay trên `document.documentElement`.<br>- Tự động kích nút `.ytp-subtitles-button` nếu chưa có transcript.<br>- Đồng bộ câu hiện tại theo `video.currentTime` (`setInterval` 200ms).<br>- Dịch câu hiện tại ngay, prefetch tuần tự 4 câu tiếp theo (cách nhau `120ms`), retry 1 lần sau `1.2s`.<br>- Hỗ trợ phím `A` (lùi câu), `S` (lặp câu), `D` (câu tiếp). |
| Backend Orange Pi Lite | [portable-web/src/routes.rs](file:///c:/videoquiz/portable-web/src/routes.rs) | Endpoint `GET /api/videos/transcript?videoId=...` (commit `c558d18`), dùng sẵn `fetch_youtube_transcript_with_mode` trong [youtube.rs](file:///c:/videoquiz/portable-web/src/youtube.rs) + cache SQLite (`yt:tr:v1:<videoId>`). Có thể hoàn tác bằng `git revert c558d18`. |

---

## 2. Luồng hoạt động khi mở 1 video YouTube

```text
Mở / chuyển video (yt-navigate-finish)
  ├─ Gắn HIDE_CLASS lên <html> và .html5-video-player (ẩn CC gốc)
  ├─ Reset cues, activeCueIdx, fetchedTimedTextUrls, syncTimer
  ├─ Bước 1: Quét performance resource tìm /api/timedtext?v=<vid> (có token pot)
  ├─ Bước 2: Gọi Background GET_YT_TRANSCRIPT → Orange Pi Lite /api/videos/transcript → HTML watch page
  ├─ Bước 3: Nếu vẫn chưa có cues → tự kích nút CC (.ytp-subtitles-button) tối đa 8 lần (mỗi 500ms)
  │          └─ Nếu CC đang bật: tắt → 200ms → bật lại để YouTube phát /api/timedtext mới
  ├─ Khi có cues: syncFromTranscript() (mỗi 200ms) → renderCaption(text)
  │          ├─ Dòng EN: tách từ click được (bấm là pause + mở LookupCard)
  │          └─ Dòng VI: requestTranslation(text) + prefetchAround(idx) tuần tự 4 câu
```

---

## 3. Nhật ký thay đổi & lỗi đã gặp

### Lần 1 — Bản MVP đọc DOM (`.ytp-caption-segment`)
- **Cách làm**: Dùng `MutationObserver` theo dõi `.ytp-caption-segment`, debounce `120ms`, gọi `TRANSLATE` qua Orange Pi Lite.
- **Lỗi gặp phải**:
  - Phụ đề auto-gen nhả từng chữ → dòng tiếng Anh **nhảy liên tục**, mỗi 0.3–0.5s gửi 1 request dịch mới → dịch chậm, không kịp.
- **Hướng xử lý**: Chuyển sang tải toàn bộ track phụ đề để gộp thành câu hoàn chỉnh.

### Lần 2 — Fetch `watch?v=...` / InnerTube từ Background Worker
- **Cách làm**: Thử fetch InnerTube `ANDROID`/`IOS` và HTML `watch?v=...` trong [src/background/transcript.ts](file:///c:/videoquiz/extension/src/background/transcript.ts).
- **Lỗi gặp phải**:
  - Chrome Extension không cho giả `User-Agent` Android/iOS trên `fetch()`.
  - Link `timedtext` lấy từ HTML `watch?v=...` thiếu token `pot` của trình phát nên trả body rỗng → rơi về `DOM fallback`, vẫn nhảy từng chữ.

### Lần 3 — Bắt `/api/timedtext` bằng `PerformanceObserver`
- **Cách làm**: Tách parser sang [src/shared/transcript.ts](file:///c:/videoquiz/extension/src/shared/transcript.ts); trong [src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts) dùng `PerformanceObserver` bắt chính URL `/api/timedtext?v=<vid>&pot=...` mà trình phát YouTube tự gọi.
- **Kết quả**: Video đầu tiên bắt được full-sentence cues.
- **Lỗi mới gặp phải**:
  - Khi chuyển sang video khác (SPA navigation), buffer `PerformanceResourceTiming` (~250 entries) bị đầy hoặc state cũ (`cues`, `fetchedTimedTextUrls`, `syncTimer`) chưa reset sạch → lại nhảy chữ.

### Lần 4 — Fix SPA navigation & tăng buffer
- **Sửa**:
  - `performance.setResourceTimingBufferSize(1000)`.
  - Reset sạch `cues`, `activeCueIdx`, `usingFallback`, `fetchedTimedTextUrls`, `syncTimer` trong `yt-navigate-finish`.
  - Cho phép `PerformanceObserver` nâng cấp từ fallback lên full-sentence ngay khi `/api/timedtext` về.
- **Lỗi mới gặp phải**:
  - Vài giây đầu khi mới bấm vào video vẫn nhảy chữ vì `setTimeout(..., 1500)` bật `startDomFallback()` sớm trước khi `/api/timedtext` kịp tải.

### Lần 5 — Tăng thời gian chờ & thêm endpoint Orange Pi Lite (`c558d18`)
- **Sửa**:
  - Backend [portable-web/src/routes.rs](file:///c:/videoquiz/portable-web/src/routes.rs): thêm `GET /api/videos/transcript?videoId=...` có cache SQLite.
  - Extension: ẩn CC gốc ngay từ `0ms`, gọi song song Orange Pi Lite + `PerformanceObserver`.
  - Nâng timeout trước DOM fallback lên `6s`, sau đó **bỏ hẳn tự động gọi `startDomFallback()`**.

### Lần 6 — Chuyển `TRANSLATE` sang gọi trực tiếp Google Translate
- **Triệu chứng**: Dịch bị chậm, câu có dịch câu không dịch do đi vòng `Chrome → Tailscale → Orange Pi Lite → Google Translate`.
- **Sửa** ([src/background/index.ts](file:///c:/videoquiz/extension/src/background/index.ts)):
  - `TRANSLATE` gọi trực tiếp `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=...` (cache 500 câu) → fallback MyMemory → fallback Orange Pi Lite.
  - `LOOKUP`, `CONTEXT_EXPLAIN`, `SAVE_VOCAB` vẫn đi qua Orange Pi Lite (dùng Groq key & SQLite).

### Lần 7 — Tắt hẳn `DOM fallback` & ẩn toàn diện CC gốc
- **Triệu chứng**: Vẫn thấy phụ đề DOM.
- **Sửa** ([src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts)):
  - Ẩn `.ytp-caption-window-container`, `.caption-window`, `.ytp-caption-window-bottom` bằng `opacity: 0 !important; visibility: hidden !important;`.
  - Gắn `HIDE_CLASS` ngay trên `document.documentElement`.
  - Ngắt tự động gọi `startDomFallback()`.
- **Lỗi mới gặp phải**:
  - Không tự hiện phụ đề khi mới vào video, phải bấm tắt/bật lại nút CC mới thấy (do YouTube chưa phát `/api/timedtext` mới).

### Lần 8 — Tự động kích nút CC (`.ytp-subtitles-button`)
- **Sửa** ([src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts)):
  - Hàm `triggerYouTubeTimedText(vid, attempt)` tự retry tối đa 8 lần (mỗi `500ms`) nếu nút CC đang `aria-disabled="true"` hoặc `display: none`.
  - Nếu `aria-pressed` là `'false'` / `null` → click bật. Nếu `'true'` → tắt → `200ms` → bật lại (bỏ điều kiện `!cues.length` để không bao giờ kẹt CC ở trạng thái tắt).

### Lần 9 — Sửa lỗi không hiện dòng tiếng Việt (throttled prefetch)
- **Triệu chứng**: Dòng tiếng Anh trọn câu hiện chuẩn và đứng yên, nhưng dòng tiếng Việt bên dưới trống.
- **Nguyên nhân nghi ngờ**: `prefetchAround` bắn 8 request `TRANSLATE` song song gây `429`/nghẽn ở Google Translate và không retry.
- **Sửa** ([src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts)):
  - Tách riêng câu hiện tại (dịch ngay) và prefetch tuần tự 4 câu tiếp theo (`120ms`/câu).
  - Thêm retry 1 lần sau `1.2s` khi lỗi.
  - Thêm `console.warn('[EchoLine YT] Translate failed:', ...)` để kiểm tra nguyên nhân thật nếu còn lỗi.

### Lần 10 — Dịch theo batch, đồng bộ `timeupdate`/`seeked` & thuật toán gộp câu thông minh
- **Mục tiêu**: Giảm ~90% số request dịch để tránh `429`, giảm CPU khi pause, và sửa lỗi chặt ngang câu trên phụ đề auto-gen không có dấu câu.
- **Sửa**:
  - [src/shared/types.ts](file:///c:/videoquiz/extension/src/shared/types.ts) & [src/background/index.ts](file:///c:/videoquiz/extension/src/background/index.ts): thêm `TRANSLATE_BATCH` nối tối đa 12 câu bằng `\n`, gửi **1 request** lên Google Translate `client=gtx`, tách `\n` và cache hàng loạt (fallback dịch lẻ nếu lệch số dòng).
  - [src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts):
    - Đổi `setInterval(200ms)` sang event `timeupdate` + `seeked` gắn trực tiếp trên `<video>` (0% CPU khi pause, bám sát ngay khi tua).
    - `prefetchAround` gọi `TRANSLATE_BATCH` cho 12 câu tiếp theo.
    - Nếu người dùng tua tới câu chưa nằm trong `inflight` giữa lúc batch đang chạy, `requestTranslation(text)` vẫn dịch ngay câu đó.
  - [src/shared/transcript.ts](file:///c:/videoquiz/extension/src/shared/transcript.ts):
    - Dùng `tOffsetMs` từng từ của `json3` để đồng bộ thời gian chuẩn xác.
    - Hạ `PAUSE_GAP_SEC` từ `1.8s` xuống `0.65s`.
    - Ngưỡng mềm `11 từ / 70 ký tự` (ưu tiên ngắt sau `, ; : —` hoặc trước từ nối `and/but/so/because/which/that/when/...`).
    - Ngưỡng cứng `20 từ / 120 ký tự` (tự lùi lại nếu cuối câu rơi vào từ lơ lửng như `the`, `a`, `to`, `of`, `in`, `is`, `are`, `was`...).

### Lần 11 — Chạy song song (race) `GET_YT_TRANSCRIPT` và kích nút CC (`400ms`)
- **Triệu chứng**: Qua Network tab, YouTube mất tới ~10–15 giây mới bắn `/api/timedtext` do bước kích nút CC phải đứng chờ `await GET_YT_TRANSCRIPT` (Orange Pi Lite / HTML fallback) xong/timeout.
- **Sửa** ([src/content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts)):
  - Không `await` `GET_YT_TRANSCRIPT` trước khi kích nút CC; chuyển sang `.then(...)` bất đồng bộ.
  - Chạy song song `setTimeout(..., 400)` gọi `triggerYouTubeTimedText(vid, 0)` nếu chưa có `cues` để ép YouTube phát `/api/timedtext` ngay ở giây thứ 1–2.

---

## 4. Checklist chẩn đoán khi còn lỗi

Khi gặp lỗi không hiện phụ đề hoặc không hiện bản dịch, mở **DevTools (`F12`) → Console** lọc `EchoLine YT`:

1. **Không thấy dòng `[EchoLine YT] Loaded ... full-sentence cues`**:
   - Chưa lấy được transcript (kiểm tra `GET /api/videos/transcript?videoId=...` trên Orange Pi Lite hoặc xem nút CC có đang bật không).
2. **Thấy `[EchoLine YT] Translate failed: ...`**:
   - Xem lỗi cụ thể (mạng, `429` Google Translate, `Extension context invalidated`, hay timeout).
3. **Thấy phụ đề gốc của YouTube đè lên trên**:
   - Kiểm tra xem có bật **Live Caption của Chrome**, **Language Reactor**, hay một extension phụ đề khác không.
   - Kiểm tra class `echoline-hide-native-cc` có đang gắn trên `<html>` không.
4. **Kiểm tra sau khi sửa code extension**:
   - Chạy `npm run build` trong `c:\videoquiz\extension`.
   - Vào `chrome://extensions` → bấm **Reload** cho **EchoLine Lookup**.
   - Quay lại tab YouTube → bấm **F5** (nếu không F5, content script cũ sẽ bị `Extension context invalidated`).
