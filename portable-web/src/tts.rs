use serde_json::json;
use std::path::PathBuf;
use std::time::Duration;

pub fn reading_audio_path(id: i64, ext: &str) -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("EchoLine")
        .join("reading_audio")
        .join(format!("{}.{}", id, ext))
}

fn find_wav_data_chunk(wav: &[u8]) -> Option<(usize, usize)> {
    if wav.len() < 44 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    while pos + 8 <= wav.len() {
        let id = &wav[pos..pos + 4];
        let size = u32::from_le_bytes([wav[pos + 4], wav[pos + 5], wav[pos + 6], wav[pos + 7]]) as usize;
        if id == b"data" {
            let start = pos + 8;
            let end = start.saturating_add(size).min(wav.len());
            return Some((pos, end - start));
        }
        pos = pos.saturating_add(8).saturating_add(size);
        if pos % 2 == 1 {
            pos += 1;
        }
    }
    None
}

pub fn concat_wav_chunks(chunks: &[Vec<u8>]) -> Option<Vec<u8>> {
    let first = chunks.first()?;
    if chunks.len() == 1 {
        return Some(first.clone());
    }
    let (data_chunk_pos, first_data_len) = find_wav_data_chunk(first)?;
    let header_len = data_chunk_pos + 8;
    let mut out = Vec::new();
    out.extend_from_slice(&first[..header_len]);
    out.extend_from_slice(&first[header_len..header_len + first_data_len]);

    for chunk in &chunks[1..] {
        if let Some((pos, len)) = find_wav_data_chunk(chunk) {
            let start = pos + 8;
            out.extend_from_slice(&chunk[start..start + len]);
        }
    }

    let total_riff_size = (out.len().saturating_sub(8)) as u32;
    let total_data_size = (out.len().saturating_sub(header_len)) as u32;
    out[4..8].copy_from_slice(&total_riff_size.to_le_bytes());
    out[data_chunk_pos + 4..data_chunk_pos + 8].copy_from_slice(&total_data_size.to_le_bytes());
    Some(out)
}

pub async fn synthesize_groq_wav(http: &reqwest::Client, api_key: &str, chunks: &[String]) -> Option<Vec<u8>> {
    let mut wav_chunks: Vec<Vec<u8>> = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let body = json!({
            "model": "canopylabs/orpheus-v1-english",
            "input": chunk,
            "voice": "hannah",
            "response_format": "wav"
        });
        let res = http
            .post("https://api.groq.com/openai/v1/audio/speech")
            .header("Authorization", format!("Bearer {}", api_key))
            .json(&body)
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let bytes = res.bytes().await.ok()?;
        if bytes.len() < 44 {
            return None;
        }
        wav_chunks.push(bytes.to_vec());
    }
    concat_wav_chunks(&wav_chunks)
}

pub fn split_tts_chunks(text: &str, max_len: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if !current.is_empty() && current.len() + 1 + word.len() > max_len {
            chunks.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
        if (word.ends_with('.') || word.ends_with('!') || word.ends_with('?')) && current.len() >= max_len / 2 {
            chunks.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_split_tts_chunks_respects_max_len() {
        let chunks = split_tts_chunks("One two three four five. Six seven eight nine ten.", 20);
        assert!(chunks.iter().all(|c| c.len() <= 20));
        assert_eq!(chunks.join(" "), "One two three four five. Six seven eight nine ten.");
    }
}
