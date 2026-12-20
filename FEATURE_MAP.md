# EchoLine (`c:\videoquiz`) — Feature Map & Architecture

> Bản đồ dự án dùng chung cho mọi phiên làm việc. Trước khi sửa code, đối chiếu đúng file và API ở đây; sau khi sửa xong, chạy `npm run verify` ở thư mục gốc.

---

## 1. Cấu trúc tổng thể

| Thư mục | Vai trò | Tech stack | Lệnh kiểm tra |
|---|---|---|---|
| `client/` | Web app (desktop + mobile PWA) | React 18, TypeScript, Tailwind CSS, Vite | `npm --prefix client test && npm --prefix client run build` |
| `portable-web/` | Backend chính chạy trên **Orange Pi Lite** (nhúng `client/dist`) | Rust, Axum, SQLite (`echoline.db`), Groq/Gemini API | `cargo check` (trên Linux/CI; `.github/workflows/release-exe.yml` build ARMv7) |
| `extension/` | Chrome Extension MV3 tra từ & phụ đề song ngữ YouTube | TypeScript, esbuild, Shadow DOM | `npm --prefix extension test && npm --prefix extension run typecheck && npm --prefix extension run build` |
| `server/` | Backend Node/Express/Supabase (legacy, không dùng trên Orange Pi Lite) | Node, Express, pg/Supabase | `npm --prefix server test` |

**Lệnh chuẩn ở root**: `npm run verify` (chạy test `client` + test `extension` + typecheck + build cả `extension` và `client`).

**Giao diện**: [tokens.json](file:///c:/videoquiz/tokens.json) (theo [DESIGN.md](file:///c:/videoquiz/DESIGN.md)) là nguồn token duy nhất; [client/tailwind.config.js](file:///c:/videoquiz/client/tailwind.config.js) đọc file này và map lại `neutral`/`indigo` → đổi màu/radius ở `tokens.json`, không sửa từng component.

---

## 2. Bản đồ tính năng → File → API / Database

### A. Thư viện Video & Nhiệm vụ hàng ngày
- **UI**: [Home.tsx](file:///c:/videoquiz/client/src/pages/Home.tsx)
- **Backend**: `GET /api/videos`, `POST /api/videos/import`, `DELETE /api/videos/{id}`, `GET /api/daily-quests` trong [portable-web/src/routes.rs](file:///c:/videoquiz/portable-web/src/routes.rs)
- **Parser YouTube**: [portable-web/src/youtube.rs](file:///c:/videoquiz/portable-web/src/youtube.rs) (InnerTube `ANDROID`/`IOS`, parse XML/SRT/VTT)
- **Bảng DB**: `videos`, `segments`, `user_videos`, `practice_progress`

### B. Luyện nghe Dictation, Shadowing & Tra từ trên phụ đề
- **UI**: [Watch.tsx](file:///c:/videoquiz/client/src/pages/Watch.tsx), [YouTubePlayer.tsx](file:///c:/videoquiz/client/src/components/YouTubePlayer.tsx), [ClickableSubtitle.tsx](file:///c:/videoquiz/client/src/components/ClickableSubtitle.tsx), [DictationPanel.tsx](file:///c:/videoquiz/client/src/components/DictationPanel.tsx), [ShadowingPanel.tsx](file:///c:/videoquiz/client/src/components/ShadowingPanel.tsx), [WordPopover.tsx](file:///c:/videoquiz/client/src/components/WordPopover.tsx)
- **Logic thuần**: [grading.ts](file:///c:/videoquiz/client/src/lib/grading.ts), [diff.ts](file:///c:/videoquiz/client/src/lib/diff.ts)
- **Backend**: `GET /api/videos/{id}`, `POST /api/progress`, `GET /api/lookup`, `GET /api/lookup/translate`
- **Bảng DB**: `segments`, `practice_progress`, `lookup_cache`

### C. Sổ từ vựng, Kho Oxford 5000 & Ôn tập SRS (SM-2)
- **UI**: [Vocab.tsx](file:///c:/videoquiz/client/src/pages/Vocab.tsx), [WordBankPanel.tsx](file:///c:/videoquiz/client/src/components/WordBankPanel.tsx), [Review.tsx](file:///c:/videoquiz/client/src/pages/Review.tsx)
- **Backend**: `GET/POST /api/vocab`, `PATCH/DELETE /api/vocab/{id}`, `GET /api/vocab/review`, `POST /api/vocab/{id}/review`, `GET /api/word-bank`, `GET /api/word-bank/stats`, `GET /api/word-bank/{word}`, `POST /api/vocab/from-bank` trong [routes.rs](file:///c:/videoquiz/portable-web/src/routes.rs) & [portable-web/src/srs.rs](file:///c:/videoquiz/portable-web/src/srs.rs)
- **Bảng DB**: `vocab_items`, `word_bank`, `lookup_cache`

### D. Tra cứu sâu IELTS & Đọc hiểu (kèm Audio)
- **UI**: [Lookup.tsx](file:///c:/videoquiz/client/src/pages/Lookup.tsx), [DeepWordCard.tsx](file:///c:/videoquiz/client/src/components/DeepWordCard.tsx), [Reading.tsx](file:///c:/videoquiz/client/src/pages/Reading.tsx)
- **Backend**: `POST /api/lookup/deep`, `GET /api/lookup/deep/recent`, `GET/POST /api/reading`, `POST /api/reading/generate` (chọn CEFR `A1–C2`), `GET /api/reading/{id}/audio` ([tts.rs](file:///c:/videoquiz/portable-web/src/tts.rs): Groq Orpheus WAV + Google TTS MP3 fallback, lưu file rời tại `EchoLine/reading_audio/`), `DELETE /api/reading/{id}` (xóa cả audio)
- **Bảng DB**: `lookup_cache`, `reading_articles`

### E. Tài khoản, Cài đặt & Tự động cập nhật
- **UI**: [Navbar.tsx](file:///c:/videoquiz/client/src/components/Navbar.tsx) (Desktop pill dock + Mobile bottom bar), [AuthModal.tsx](file:///c:/videoquiz/client/src/components/AuthModal.tsx), [SettingsModal.tsx](file:///c:/videoquiz/client/src/components/SettingsModal.tsx), [App.tsx](file:///c:/videoquiz/client/src/App.tsx)
- **Backend**: `POST /api/auth/register|login|logout`, `GET /api/auth/me` (hỗ trợ cả Cookie `echoline_session` & `Authorization: Bearer <token>`), `GET/POST /api/settings` (lưu `users.api_key` Groq/Gemini), `GET /api/update/check`, `POST /api/update/apply`
- **Bảng DB**: `users`, `sessions`

### F. Chrome Extension MV3 (`extension/`)
- **Popup & Cài đặt**: [popup.html](file:///c:/videoquiz/extension/src/popup/popup.html), [popup.ts](file:///c:/videoquiz/extension/src/popup/popup.ts), [storage.ts](file:///c:/videoquiz/extension/src/shared/storage.ts)
- **Background Worker**: [background/index.ts](file:///c:/videoquiz/extension/src/background/index.ts) (proxy API EchoLine tránh CORS/Mixed Content, `TRANSLATE` & `TRANSLATE_BATCH` gọi thẳng Google Translate `client=gtx`), [background/transcript.ts](file:///c:/videoquiz/extension/src/background/transcript.ts)
- **Tra từ bôi đen trên mọi web**: [content/index.ts](file:///c:/videoquiz/extension/src/content/index.ts), [content/card.ts](file:///c:/videoquiz/extension/src/content/card.ts), [content/position.ts](file:///c:/videoquiz/extension/src/content/position.ts)
- **Phụ đề song ngữ YouTube**: [content/youtube.ts](file:///c:/videoquiz/extension/src/content/youtube.ts) (luồng bắt `/api/timedtext`, batch prefetch, phím tắt `A`/`S`/`D`), [content/ytOverlay.ts](file:///c:/videoquiz/extension/src/content/ytOverlay.ts) (Shadow DOM overlay), [shared/transcript.ts](file:///c:/videoquiz/extension/src/shared/transcript.ts) (chi tiết xem [YOUTUBE_SUBTITLES_LOG.md](file:///c:/videoquiz/extension/YOUTUBE_SUBTITLES_LOG.md))

---

## 3. Điểm nóng "nợ kỹ thuật" cần dọn dần (Bước 3 & 4)

1. **`portable-web/src/routes.rs` (~3.100 dòng)**: đã tách phần TTS sang [tts.rs](file:///c:/videoquiz/portable-web/src/tts.rs); vẫn còn auth, lookup, vocab, word_bank, reading, videos, updater trong 1 file → nên tách dần thành `routes/auth.rs`, `routes/lookup.rs`, `routes/vocab.rs`, `routes/reading.rs`, `routes/videos.rs`.
2. **`extension/src/content/youtube.ts`**: đã tách Shadow DOM UI sang [ytOverlay.ts](file:///c:/videoquiz/extension/src/content/ytOverlay.ts) và xóa bỏ DOM fallback cũ; còn lại ~330 dòng gọn nhẹ.
3. **`portable-web/src/db.rs` còn bảng `whisper_jobs`**: dù pipeline Whisper đã bỏ, bảng và câu cleanup vẫn còn trong `init_db` (có thể giữ để tương thích DB cũ hoặc dọn sau).
4. **Cơ chế `generate_reading`**: lấy `ORDER BY RANDOM() LIMIT 8` từ `vocab_items` nên có thể trùng từ giữa các bài đọc liên tiếp nếu chưa lọc các `target_words` gần đây.
5. **Thư mục `server/`**: là backend Node/Supabase cũ, tách biệt với `portable-web/` đang chạy thực tế trên Orange Pi Lite — tránh sửa nhầm sang `server/` khi làm tính năng cho Orange Pi Lite.
6. **TypeScript ratcheting**: [client/tsconfig.json](file:///c:/videoquiz/client/tsconfig.json) và [extension/tsconfig.json](file:///c:/videoquiz/extension/tsconfig.json) đã bật `strict`, `noUnusedLocals`, `noUnusedParameters` (kiểm tra tự động qua `npm run verify`).
