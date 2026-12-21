use regex::Regex;
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedSegment {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionTrack {
    pub base_url: String,
    pub language_code: String,
    pub kind: Option<String>,
}

pub struct VideoMetadata {
    pub title: String,
    pub channel: String,
    pub thumbnail_url: String,
}

fn is_valid_yt_id(s: &str) -> bool {
    s.len() == 11 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn extract_youtube_id(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if is_valid_yt_id(trimmed) {
        return Some(trimmed.to_string());
    }
    let url = reqwest::Url::parse(trimmed).ok()?;
    let host = url.host_str()?.trim_start_matches("www.");
    if host == "youtu.be" {
        let seg = url.path().trim_start_matches('/').split('/').next()?;
        return is_valid_yt_id(seg).then(|| seg.to_string());
    }
    if host == "youtube.com" || host == "m.youtube.com" || host == "music.youtube.com" {
        if let Some((_, v)) = url.query_pairs().find(|(k, _)| k == "v") {
            if is_valid_yt_id(&v) {
                return Some(v.to_string());
            }
        }
        let parts: Vec<&str> = url.path().split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() >= 2 && matches!(parts[0], "embed" | "shorts" | "live") && is_valid_yt_id(parts[1]) {
            return Some(parts[1].to_string());
        }
    }
    None
}

fn parse_timestamp(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<f64> = clean.split(':').filter_map(|p| p.parse::<f64>().ok()).collect();
    match parts.as_slice() {
        [h, m, s] => Some(h * 3600.0 + m * 60.0 + s),
        [m, s] => Some(m * 60.0 + s),
        _ => None,
    }
}

pub fn parse_subtitles(raw: &str) -> Vec<ParsedSegment> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let vtt_re = Regex::new(r"(?i)^WEBVTT[^\n]*\n?").unwrap();
    let tag_re = Regex::new(r"<[^>]+>").unwrap();
    let ws_re = Regex::new(r"\s+").unwrap();

    let body = vtt_re.replace(&normalized, "").trim().to_string();
    if body.is_empty() {
        return vec![];
    }

    let mut segments = Vec::new();
    for block in body.split("\n\n") {
        let lines: Vec<&str> = block.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let Some(time_idx) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let mut split = lines[time_idx].split("-->");
        let start_raw = split.next().unwrap_or("");
        let end_part = split.next().unwrap_or("").trim();
        let end_raw = end_part.split_whitespace().next().unwrap_or("");
        let (Some(start_sec), Some(end_sec)) = (parse_timestamp(start_raw), parse_timestamp(end_raw)) else {
            continue;
        };
        if end_sec <= start_sec {
            continue;
        }
        let joined = lines[time_idx + 1..].join(" ");
        let no_tags = tag_re.replace_all(&joined, "");
        let text = ws_re.replace_all(&no_tags, " ").trim().to_string();
        if !text.is_empty() {
            segments.push(ParsedSegment { start_sec, end_sec, text });
        }
    }
    segments
}

fn decode_html_entities(input: &str) -> String {
    let mut s = input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'");
    let num_re = Regex::new(r"&#(\d+);").unwrap();
    s = num_re
        .replace_all(&s, |caps: &regex::Captures| {
            caps[1]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string())
                .unwrap_or_default()
        })
        .to_string();
    let ws_re = Regex::new(r"\s+").unwrap();
    ws_re.replace_all(&s, " ").trim().to_string()
}

fn clean_cue_text(raw: &str) -> String {
    let tag_re = Regex::new(r"<[^>]+>").unwrap();
    let no_tags = tag_re.replace_all(raw, " ");
    decode_html_entities(&no_tags).trim_start_matches(">>").trim().to_string()
}

fn is_bracket_noise(s: &str) -> bool {
    s.starts_with('[') && s.ends_with(']')
}

pub fn clamp_overlaps(mut segments: Vec<ParsedSegment>) -> Vec<ParsedSegment> {
    for i in 0..segments.len().saturating_sub(1) {
        let next_start = segments[i + 1].start_sec;
        if next_start > segments[i].start_sec && segments[i].end_sec > next_start {
            segments[i].end_sec = next_start;
        }
    }
    segments
}

pub fn parse_timed_text_xml(xml: &str) -> Vec<ParsedSegment> {
    let mut segments = Vec::new();
    let text_re = Regex::new(r#"(?s)<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>(.*?)</text>"#).unwrap();

    for cap in text_re.captures_iter(xml) {
        if let Ok(start_sec) = cap[1].parse::<f64>() {
            let dur = cap.get(2).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(3.0);
            let text = clean_cue_text(&cap[3]);
            if !text.is_empty() && !is_bracket_noise(&text) {
                segments.push(ParsedSegment {
                    start_sec: (start_sec * 100.0).round() / 100.0,
                    end_sec: ((start_sec + dur.max(1.0)) * 100.0).round() / 100.0,
                    text,
                });
            }
        }
    }

    if segments.is_empty() {
        let p_re = Regex::new(r#"(?s)<p\b[^>]*\bt="(\d+)"[^>]*>(.*?)</p>"#).unwrap();
        let s_re = Regex::new(r#"(?s)<s\b([^>]*)>(.*?)</s>"#).unwrap();
        let t_re = Regex::new(r#"\bt="(\d+)""#).unwrap();
        let sent_end_re = Regex::new(r#"[.!?]["']?$"#).unwrap();
        let ws_re = Regex::new(r"\s+").unwrap();

        let mut words: Vec<(u64, String)> = Vec::new();

        for cap in p_re.captures_iter(xml) {
            let Ok(p_start_ms) = cap[1].parse::<u64>() else { continue };
            let inner = &cap[2];
            let raw_line = clean_cue_text(inner);
            if raw_line.is_empty() || is_bracket_noise(&raw_line) {
                continue;
            }

            let mut found_s = false;
            for scap in s_re.captures_iter(inner) {
                found_s = true;
                let offset_ms = t_re.captures(&scap[1]).and_then(|c| c[1].parse::<u64>().ok()).unwrap_or(0);
                let w_text = clean_cue_text(&scap[2]);
                if !w_text.is_empty() && !is_bracket_noise(&w_text) {
                    words.push((p_start_ms + offset_ms, w_text));
                }
            }

            if !found_s {
                words.push((p_start_ms, raw_line));
            }
        }

        if !words.is_empty() {
            words.sort_by_key(|w| w.0);
            let clause_end_re = Regex::new(r#"[,;:—–]["']?$"#).unwrap();
            let is_conjunction = |w: &str| {
                let clean = w.trim_matches(|c: char| !c.is_ascii_alphabetic()).to_ascii_lowercase();
                matches!(
                    clean.as_str(),
                    "and" | "but" | "or" | "so" | "because" | "which" | "while" | "when" | "where"
                        | "if" | "although" | "though" | "instead" | "before" | "after" | "unless" | "until" | "since"
                )
            };
            let is_abbrev = |w: &str| {
                let clean = w.trim_end_matches(|c: char| c == '"' || c == '\'').to_ascii_lowercase();
                matches!(clean.as_str(), "mr." | "mrs." | "ms." | "dr." | "prof." | "sr." | "jr." | "e.g." | "i.e." | "vs." | "etc." | "u.s.")
            };

            let mut buf: Vec<(u64, String)> = Vec::new();
            let flush = |buf: &mut Vec<(u64, String)>, next_start_ms: Option<u64>, out: &mut Vec<ParsedSegment>| {
                if buf.is_empty() {
                    return;
                }
                let start_ms = buf[0].0;
                let last_ms = buf[buf.len() - 1].0;
                let end_ms = match next_start_ms {
                    Some(ns) if ns > last_ms => (last_ms + 650).min(ns),
                    _ => last_ms + 650,
                };
                let joined = buf.iter().map(|w| w.1.as_str()).collect::<Vec<_>>().join(" ");
                let text = ws_re.replace_all(&joined, " ").trim().to_string();
                let seg_end = ((end_ms.max(start_ms + 500) as f64 / 1000.0) * 100.0).round() / 100.0;
                if !text.is_empty() {
                    // Merge tiny orphan tails (e.g. "more.") into an unfinished previous segment.
                    let can_merge_prev = buf.len() <= 2
                        && out
                            .last()
                            .map(|prev| !sent_end_re.is_match(prev.text.trim()))
                            .unwrap_or(false);
                    if can_merge_prev {
                        if let Some(prev) = out.last_mut() {
                            prev.text.push(' ');
                            prev.text.push_str(&text);
                            prev.end_sec = seg_end.max(prev.end_sec);
                            buf.clear();
                            return;
                        }
                    }
                    out.push(ParsedSegment {
                        start_sec: ((start_ms as f64 / 1000.0) * 100.0).round() / 100.0,
                        end_sec: seg_end,
                        text,
                    });
                }
                buf.clear();
            };

            for i in 0..words.len() {
                let (w_ms, w_txt) = words[i].clone();
                let next = words.get(i + 1);
                let next_ms = next.map(|w| w.0);
                buf.push((w_ms, w_txt.clone()));

                let ends_sentence = sent_end_re.is_match(&w_txt) && !is_abbrev(&w_txt);
                let long_pause = next_ms.map(|ns| ns.saturating_sub(w_ms) >= 1400).unwrap_or(true);
                let remaining_to_end = words[i + 1..]
                    .iter()
                    .take(5)
                    .position(|w| sent_end_re.is_match(&w.1) && !is_abbrev(&w.1))
                    .map(|p| p + 1);
                let near_sent_end = matches!(remaining_to_end, Some(1..=2));
                let ends_clause = clause_end_re.is_match(&w_txt) && buf.len() >= 6 && !near_sent_end;
                let before_conj = buf.len() >= 9
                    && !near_sent_end
                    && next.map(|n| is_conjunction(&n.1)).unwrap_or(false);
                let too_long = buf.len() >= 16 && !near_sent_end;

                if ends_sentence || long_pause || ends_clause || before_conj || too_long {
                    flush(&mut buf, next_ms, &mut segments);
                }
            }
            flush(&mut buf, None, &mut segments);
        }
    }

    clamp_overlaps(segments)
}

pub async fn fetch_youtube_metadata(http: &reqwest::Client, youtube_id: &str) -> VideoMetadata {
    let fallback_thumb = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", youtube_id);
    let url = format!(
        "https://www.youtube.com/oembed?url={}&format=json",
        urlencoding::encode(&format!("https://www.youtube.com/watch?v={}", youtube_id))
    );
    if let Ok(res) = http.get(url).timeout(Duration::from_secs(8)).send().await {
        if res.status().is_success() {
            if let Ok(val) = res.json::<serde_json::Value>().await {
                let title = val.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
                    .unwrap_or(&format!("YouTube Video ({})", youtube_id)).to_string();
                let channel = val.get("author_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
                    .unwrap_or("YouTube").to_string();
                let thumb = val.get("thumbnail_url").and_then(|v| v.as_str()).filter(|s| !s.is_empty())
                    .unwrap_or(&fallback_thumb).to_string();
                return VideoMetadata { title, channel, thumbnail_url: thumb };
            }
        }
    }
    VideoMetadata {
        title: format!("YouTube Video ({})", youtube_id),
        channel: "YouTube".to_string(),
        thumbnail_url: fallback_thumb,
    }
}

fn select_track(tracks: Vec<CaptionTrack>, preferred_lang: &str, allow_asr: bool) -> Option<CaptionTrack> {
    if tracks.is_empty() {
        return None;
    }
    let manual = tracks
        .iter()
        .find(|t| t.language_code.starts_with(preferred_lang) && t.kind.as_deref() != Some("asr"))
        .cloned();
    if manual.is_some() || !allow_asr {
        return manual;
    }
    tracks
        .iter()
        .find(|t| t.language_code.starts_with(preferred_lang) && t.kind.as_deref() == Some("asr"))
        .or_else(|| tracks.iter().find(|t| t.kind.as_deref() == Some("asr")))
        .or_else(|| tracks.first())
        .cloned()
}

pub async fn fetch_youtube_transcript_with_mode(
    http: &reqwest::Client,
    youtube_id: &str,
    preferred_lang: &str,
    allow_asr: bool,
) -> Result<Vec<ParsedSegment>, String> {
    let clients = [
        ("ANDROID", "20.10.38", "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"),
        ("IOS", "19.45.4", "com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)"),
        ("TVHTML5_SIMPLY_EMBEDDED_PLAYER", "2.0", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
    ];

    let mut found_tracks: Vec<CaptionTrack> = Vec::new();
    let mut found_ua = clients[0].2.to_string();

    for (name, version, ua) in clients {
        let body = serde_json::json!({
            "context": {
                "client": {
                    "clientName": name,
                    "clientVersion": version,
                    "hl": preferred_lang,
                    "gl": "US"
                }
            },
            "videoId": youtube_id
        });
        if let Ok(res) = http
            .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header("User-Agent", ua)
            .json(&body)
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(val) = res.json::<serde_json::Value>().await {
                    if let Some(arr) = val.pointer("/captions/playerCaptionsTracklistRenderer/captionTracks") {
                        if let Ok(tracks) = serde_json::from_value::<Vec<CaptionTrack>>(arr.clone()) {
                            if !tracks.is_empty() {
                                found_tracks = tracks;
                                found_ua = ua.to_string();
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    if found_tracks.is_empty() {
        let ua = clients[2].2;
        if let Ok(res) = http
            .get(format!("https://www.youtube.com/watch?v={}", youtube_id))
            .header("User-Agent", ua)
            .header("Accept-Language", "en-US,en;q=0.9")
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            if let Ok(html) = res.text().await {
                let re = Regex::new(r#"(?s)"captionTracks":(\[.*?\])"#).unwrap();
                if let Some(cap) = re.captures(&html) {
                    if let Ok(tracks) = serde_json::from_str::<Vec<CaptionTrack>>(&cap[1]) {
                        found_tracks = tracks;
                        found_ua = ua.to_string();
                    }
                }
            }
        }
    }

    let track = select_track(found_tracks, preferred_lang, allow_asr).ok_or_else(|| {
        "Không lấy được phụ đề tự động từ YouTube (video tắt CC hoặc YouTube chặn IP). Hãy dán hoặc tải lên file .srt / .vtt.".to_string()
    })?;

    let cap_res = http
        .get(&track.base_url)
        .header("User-Agent", &found_ua)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Lỗi tải phụ đề: {}", e))?;

    if !cap_res.status().is_success() {
        return Err(format!("Không tải được nội dung phụ đề (HTTP {}).", cap_res.status()));
    }

    let xml = cap_res.text().await.map_err(|e| format!("Lỗi đọc phụ đề: {}", e))?;
    let segments = parse_timed_text_xml(&xml);
    if segments.is_empty() {
        return Err("Phụ đề YouTube trả về rỗng. Hãy dán hoặc tải lên file .srt / .vtt.".to_string());
    }
    Ok(segments)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_youtube_id() {
        assert_eq!(extract_youtube_id("https://youtu.be/UF8uR6Z6KLc?si=abc"), Some("UF8uR6Z6KLc".into()));
        assert_eq!(extract_youtube_id("https://www.youtube.com/watch?v=arj7oStGLkU"), Some("arj7oStGLkU".into()));
        assert_eq!(extract_youtube_id("UF8uR6Z6KLc"), Some("UF8uR6Z6KLc".into()));
        assert_eq!(extract_youtube_id("invalid"), None);
    }

    #[test]
    fn test_parse_subtitles_srt() {
        let srt = "1\n00:00:01,000 --> 00:00:03,500\nHello world.\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line.";
        let segs = parse_subtitles(srt);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].text, "Hello world.");
    }

    #[test]
    fn test_timed_text_overlap_clamping_invariant() {
        let xml = r#"<transcript><text start="1.0" dur="5.0">First sentence</text><text start="3.5" dur="4.0">Second sentence</text></transcript>"#;
        let segs = parse_timed_text_xml(xml);
        assert_eq!(segs.len(), 2);
        assert!(segs[0].end_sec <= segs[1].start_sec, "segments overlapped: {} > {}", segs[0].end_sec, segs[1].start_sec);
        assert!(segs.iter().all(|s| s.end_sec > s.start_sec && !s.text.is_empty()));
    }

    #[test]
    fn test_srv3_keeps_plain_p_lines_with_s_words() {
        let xml = r#"<timedtext><body><p t="1000" d="2000"><s>I</s><s t="200">work</s><s t="400">at</s><s t="600">SpaceX</s></p><p t="1800" d="500">SI.</p></body></timedtext>"#;
        let segs = parse_timed_text_xml(xml);
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].text, "I work at SpaceX SI.");
    }

    #[test]
    fn test_srv3_breaks_on_clauses_and_avoids_orphan_tail() {
        let sentence = "largest inputs. So, whenever you're correcting your agent, think about how you can make that a deterministic check instead of adding another line to your rules or your agents.md because it's far more reproducible when it's in code and it lets you trust it more.";
        let mut s_tags = String::new();
        for (i, w) in sentence.split_whitespace().enumerate() {
            s_tags.push_str(&format!(r#"<s t="{}">{}</s>"#, i * 250, w));
        }
        let xml = format!(r#"<timedtext><body><p t="1000" d="20000">{}</p></body></timedtext>"#, s_tags);
        let segs = parse_timed_text_xml(&xml);
        assert!(segs.len() >= 3, "expected multiple clause chunks, got: {:?}", segs);
        assert!(segs[0].text.ends_with("inputs."), "first chunk should end sentence: {:?}", segs[0].text);
        assert!(
            segs.last().unwrap().text.split_whitespace().count() >= 3,
            "last chunk should not be an orphan word: {:?}",
            segs.last().unwrap().text
        );
        assert!(
            segs.iter().all(|s| s.text.split_whitespace().count() <= 18),
            "chunk too long: {:?}",
            segs
        );
    }
}
