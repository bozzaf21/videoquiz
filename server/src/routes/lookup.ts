import { Router } from 'express';
import type { DbClient } from '../db.js';

interface DictionaryApiEntry {
  word: string;
  phonetic?: string;
  phonetics?: Array<{ text?: string; audio?: string }>;
  meanings?: Array<{
    partOfSpeech?: string;
    definitions?: Array<{ definition?: string; example?: string }>;
  }>;
}

export interface LookupResult {
  word: string;
  phonetic: string;
  audioUrl: string;
  partOfSpeech: string;
  definitions: Array<{ partOfSpeech: string; definition: string; example?: string }>;
  viMeaning: string;
  sentenceTranslation?: string;
}

async function fetchDictionaryEntry(word: string): Promise<{
  phonetic: string;
  audioUrl: string;
  partOfSpeech: string;
  definitions: LookupResult['definitions'];
}> {
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { phonetic: '', audioUrl: '', partOfSpeech: '', definitions: [] };
    const entries = (await res.json()) as DictionaryApiEntry[];
    const first = entries[0];
    if (!first) return { phonetic: '', audioUrl: '', partOfSpeech: '', definitions: [] };

    const phonetic = first.phonetic || first.phonetics?.find((p) => p.text)?.text || '';
    const audioUrl = first.phonetics?.find((p) => p.audio)?.audio || '';
    let partOfSpeech = '';
    const definitions: LookupResult['definitions'] = [];

    for (const m of first.meanings ?? []) {
      if (!partOfSpeech && m.partOfSpeech) partOfSpeech = m.partOfSpeech;
      for (const d of (m.definitions ?? []).slice(0, 2)) {
        if (d.definition) {
          definitions.push({
            partOfSpeech: m.partOfSpeech || '',
            definition: d.definition,
            example: d.example,
          });
        }
      }
      if (definitions.length >= 3) break;
    }

    return { phonetic, audioUrl, partOfSpeech, definitions };
  } catch {
    return { phonetic: '', audioUrl: '', partOfSpeech: '', definitions: [] };
  }
}

async function lookupWithGemini(word: string, sentence: string): Promise<{
  phonetic?: string;
  partOfSpeech?: string;
  viMeaning?: string;
  definitionEn?: string;
  sentenceTranslation?: string;
} | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const prompt = sentence
    ? `You are an English-Vietnamese dictionary for language learners.
Target word: "${word}"
Context sentence: "${sentence}"

Return JSON only:
- "phonetic": IPA transcription of "${word}" (e.g. "/slɒp/")
- "partOfSpeech": part of speech in this context (noun, verb, adjective, etc.)
- "viMeaning": concise, natural Vietnamese meaning of "${word}" in this exact context (including slang/idiom meaning if applicable)
- "definitionEn": one clear, modern English definition matching this context
- "sentenceTranslation": natural Vietnamese translation of the full context sentence`
    : `You are an English-Vietnamese dictionary.
Target word: "${word}"
Return JSON only with fields: "phonetic", "partOfSpeech", "viMeaning" (concise Vietnamese meaning), "definitionEn" (clear English definition).`;

  for (const model of ['gemini-3.1-flash-lite-preview', 'gemini-flash-latest']) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.2,
            },
          }),
          signal: AbortSignal.timeout(15000),
        }
      );
      if (!res.ok) continue;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) continue;
      return JSON.parse(rawText) as {
        phonetic?: string;
        partOfSpeech?: string;
        viMeaning?: string;
        definitionEn?: string;
        sentenceTranslation?: string;
      };
    } catch {
      continue;
    }
  }
  return null;
}

async function translateFallback(text: string): Promise<string> {
  try {
    const res = await fetch(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=${encodeURIComponent(text)}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) return '';
    const data = (await res.json()) as [Array<[string, string]>];
    const translated = (data[0] ?? []).map((chunk) => chunk[0]).join('').trim();
    return translated.toLowerCase() === text.toLowerCase() ? '' : translated;
  } catch {
    return '';
  }
}

export function createLookupRouter(db: DbClient): Router {
  const router = Router();

  router.get('/translate', async (req, res, next) => {
    try {
      const text = typeof req.query.text === 'string' ? req.query.text.trim() : '';
      if (!text) {
        res.status(400).json({ error: 'Thiếu câu cần dịch.' });
        return;
      }
      const cacheKey = `tr:vi:${text}`;
      const cached = await db.queryOne<{ payload: string }>(
        'SELECT payload FROM lookup_cache WHERE word = $1',
        [cacheKey]
      );
      if (cached?.payload) {
        res.json({ translation: cached.payload });
        return;
      }
      const translation = await translateFallback(text);
      if (translation) {
        await db.run(
          'INSERT INTO lookup_cache (word, payload) VALUES ($1, $2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload',
          [cacheKey, translation]
        );
      }
      res.json({ translation });
    } catch (err) {
      next(err);
    }
  });

  router.get('/deep/recent', async (_req, res, next) => {
    try {
      const rows = await db.query<{ word: string; payload: string }>(
        "SELECT word, payload FROM lookup_cache WHERE word LIKE 'deep:v1:%' ORDER BY updated_at DESC LIMIT 20"
      );
      const items = rows
        .map((r) => {
          try {
            return { term: r.word.replace(/^deep:v1:/, ''), result: JSON.parse(r.payload) };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.post('/deep', async (req, res, next) => {
    try {
      const raw = typeof req.body?.term === 'string' ? req.body.term : '';
      const term = raw.replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
      if (
        !term ||
        term.length > 40 ||
        term.split(' ').length > 4 ||
        !/^[a-z][a-z' -]*[a-z]$/.test(term) && !/^[a-z]$/.test(term)
      ) {
        res.status(400).json({
          ok: false,
          code: 'invalid',
          error: 'Chỉ nhập một từ hoặc cụm từ tiếng Anh, tối đa 4 chữ.',
        });
        return;
      }

      const cacheKey = `deep:v1:${term}`;
      const cached = await db.queryOne<{ payload: string }>(
        'SELECT payload FROM lookup_cache WHERE word = $1',
        [cacheKey]
      );
      if (cached?.payload) {
        res.json({ ok: true, cached: true, result: JSON.parse(cached.payload) });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        res.status(400).json({
          ok: false,
          code: 'no_key',
          error: 'Cần nhập Gemini API Key trong Cài đặt (biểu tượng bánh răng) để dùng Tra cứu IELTS.',
        });
        return;
      }

      const prompt = `You are an expert IELTS English-Vietnamese vocabulary tutor for Vietnamese learners.
Analyze the English word or phrase: "${term}"
If misspelled or invalid, return JSON {"valid":false,"suggestions":[...up to 5 closest valid spellings]}.
If valid, return JSON with keys: valid (true), suggestions ([]), term, ipa, pos, level (CEFR A1-C2), meaning (Vietnamese), definition (English), family (string[]), collocations (string[]), usage ([{part:"task1"|"task2"|"speaking",sentence,note}]), paraphrases ([{phrase,note}]), antonyms ([{word,note}]), contexts ([{label,note,example}]), topics (string[]), mistakes ([{wrong,right,why}]), samples ([{sentence,why}]), pronunciation ({stress,tips:string[],practice}), grammar ([{pattern,example,note}]). Return strictly valid JSON only.`;

      let parsed: Record<string, unknown> | null = null;
      let lastErr = '';
      for (const model of [
        'gemini-3.1-flash-lite-preview',
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash',
        'gemini-flash-latest',
      ]) {
        try {
          const gRes = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                  responseMimeType: 'application/json',
                  temperature: 0.25,
                  ...(model.startsWith('gemini-2.5') ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
                },
              }),
              signal: AbortSignal.timeout(45000),
            }
          );
          if (!gRes.ok) {
            const errJson = (await gRes.json().catch(() => ({}))) as { error?: { message?: string } };
            lastErr = `${model}: ${errJson.error?.message || `HTTP ${gRes.status}`}`;
            continue;
          }
          const data = (await gRes.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!rawText) {
            lastErr = `${model}: phản hồi không có text`;
            continue;
          }
          const trimmed = rawText.trim().replace(/^```json\s*/i, '').replace(/^```/, '').replace(/```$/, '').trim();
          const obj = JSON.parse(trimmed) as unknown;
          parsed = Array.isArray(obj) ? (obj[0] as Record<string, unknown>) : (obj as Record<string, unknown>);
          break;
        } catch (e) {
          lastErr = `${model}: ${e instanceof Error ? e.message : 'lỗi kết nối'}`;
          continue;
        }
      }

      if (!parsed) {
        res.status(502).json({
          ok: false,
          code: 'failed',
          error: `Không gọi được Gemini API (${lastErr || 'lỗi không xác định'}).`,
        });
        return;
      }

      if (parsed.valid === false) {
        res.json({
          ok: false,
          code: 'not_word',
          suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
          error: 'Chưa tìm thấy từ này. Hãy kiểm tra lại chính tả.',
        });
        return;
      }

      await db.run(
        "INSERT INTO lookup_cache (word, payload, updated_at) VALUES ($1, $2, datetime('now')) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload, updated_at = datetime('now')",
        [cacheKey, JSON.stringify(parsed)]
      );
      res.json({ ok: true, cached: false, result: parsed });
    } catch (err) {
      next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      const rawWord = typeof req.query.word === 'string' ? req.query.word : '';
      const sentence = typeof req.query.sentence === 'string' ? req.query.sentence.trim() : '';

      const word = rawWord
        .trim()
        .toLowerCase()
        .replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '');

      if (!word) {
        res.status(400).json({ error: 'Thiếu từ cần tra.' });
        return;
      }

      const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
      const cacheKey = hasGemini ? `gemini:v1:${word}::${sentence}` : word;

      const cached = await db.queryOne<{ payload: string }>(
        'SELECT payload FROM lookup_cache WHERE word = $1',
        [cacheKey]
      );

      if (cached) {
        const parsed = JSON.parse(cached.payload) as LookupResult;
        if (sentence && !parsed.sentenceTranslation) {
          parsed.sentenceTranslation = await translateFallback(sentence);
        }
        res.json(parsed);
        return;
      }

      const [dict, gemini] = await Promise.all([
        fetchDictionaryEntry(word),
        hasGemini ? lookupWithGemini(word, sentence) : Promise.resolve(null),
      ]);

      if (gemini) {
        const definitions: LookupResult['definitions'] = [];
        if (gemini.definitionEn) {
          definitions.push({
            partOfSpeech: gemini.partOfSpeech || dict.partOfSpeech || '',
            definition: gemini.definitionEn,
          });
        }
        for (const d of dict.definitions) {
          if (definitions.length >= 3) break;
          definitions.push(d);
        }

        const result: LookupResult = {
          word,
          phonetic: gemini.phonetic || dict.phonetic,
          audioUrl: dict.audioUrl,
          partOfSpeech: gemini.partOfSpeech || dict.partOfSpeech,
          definitions,
          viMeaning: gemini.viMeaning || '',
          sentenceTranslation: gemini.sentenceTranslation || '',
        };

        await db.run(
          'INSERT INTO lookup_cache (word, payload) VALUES ($1, $2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload',
          [cacheKey, JSON.stringify(result)]
        );
        res.json(result);
        return;
      }

      const viMeaning = await translateFallback(word);
      const result: LookupResult = {
        word,
        phonetic: dict.phonetic,
        audioUrl: dict.audioUrl,
        partOfSpeech: dict.partOfSpeech,
        definitions: dict.definitions,
        viMeaning,
      };

      if (dict.definitions.length > 0 || viMeaning) {
        await db.run(
          'INSERT INTO lookup_cache (word, payload) VALUES ($1, $2) ON CONFLICT(word) DO UPDATE SET payload = excluded.payload',
          [word, JSON.stringify(result)]
        );
      }

      if (sentence) {
        result.sentenceTranslation = await translateFallback(sentence);
      }

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
