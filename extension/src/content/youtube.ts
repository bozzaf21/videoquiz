import { getSettings } from '../shared/storage';
import { parseTimedTextBody } from '../shared/transcript';
import type { BgRequest, BgResponse, TranscriptCue } from '../shared/types';
import type { LookupCard } from './card';
import { YtSubtitleOverlay } from './ytOverlay';

function sendBg<T>(msg: BgRequest): Promise<BgResponse<T>> {
  if (!chrome?.runtime?.id) {
    return Promise.resolve({ ok: false, error: 'Extension context invalidated.' });
  }
  return (chrome.runtime.sendMessage(msg) as Promise<BgResponse<T>>).catch(() => ({
    ok: false,
    error: 'Lỗi kết nối background.',
  }));
}

function getCurrentVideoId(): string {
  if (location.pathname === '/watch') {
    return new URLSearchParams(location.search).get('v') || '';
  }
  return '';
}

function findCueIndex(cues: TranscriptCue[], time: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (time < c.start) hi = mid - 1;
    else if (time >= c.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    (target as HTMLElement).isContentEditable
  );
}

export function initYouTubeDualSubs(card: LookupCard): void {
  if (!/(^|\.)youtube\.com$/i.test(location.hostname)) return;

  const overlay = new YtSubtitleOverlay();
  const transCache = new Map<string, string>();
  const inflight = new Set<string>();
  const fetchedTimedTextUrls = new Set<string>();

  let enabled = true;
  let cues: TranscriptCue[] = [];
  let activeVideoId = '';
  let activeCueIdx = -1;
  let autoToggledVideoId = '';
  let batchInflight = false;
  let currentPlayer: HTMLElement | null = null;
  let boundVideo: HTMLVideoElement | null = null;
  let syncTimer: number | null = null;

  const updateVisibleVietnamese = (sourceText: string, translation: string): void => {
    if (cues[activeCueIdx]?.text === sourceText) {
      overlay.setVietnamese(translation);
    }
  };

  const requestTranslation = (text: string, retry = false): void => {
    if (transCache.has(text) || inflight.has(text)) return;
    inflight.add(text);

    sendBg<{ translation: string }>({ type: 'TRANSLATE', text }).then((res) => {
      inflight.delete(text);
      if (res.ok && res.data.translation) {
        transCache.set(text, res.data.translation);
        if (transCache.size > 400) {
          const oldest = transCache.keys().next().value;
          if (oldest) transCache.delete(oldest);
        }
        updateVisibleVietnamese(text, res.data.translation);
      } else {
        console.warn('[EchoLine YT] Translate failed:', res.ok ? 'empty response' : res.error);
        if (!retry) window.setTimeout(() => requestTranslation(text, true), 1200);
      }
    });
  };

  const prefetchAround = (idx: number): void => {
    if (!cues.length || idx < 0 || batchInflight) return;
    const targets: string[] = [];
    for (let i = idx; i < Math.min(cues.length, idx + 12); i++) {
      const t = cues[i].text;
      if (!transCache.has(t) && !inflight.has(t)) targets.push(t);
    }
    if (!targets.length) return;

    batchInflight = true;
    for (const t of targets) inflight.add(t);

    sendBg<{ translations: Record<string, string> }>({
      type: 'TRANSLATE_BATCH',
      texts: targets,
    }).then((res) => {
      batchInflight = false;
      for (const t of targets) inflight.delete(t);
      if (res.ok && res.data.translations) {
        for (const [src, tr] of Object.entries(res.data.translations)) {
          if (tr) transCache.set(src, tr);
        }
        if (transCache.size > 400) {
          const keys = Array.from(transCache.keys()).slice(0, 120);
          for (const k of keys) transCache.delete(k);
        }
        const activeText = cues[activeCueIdx]?.text;
        if (activeText && transCache.has(activeText)) {
          overlay.setVietnamese(transCache.get(activeText) || '');
        }
      } else {
        console.warn('[EchoLine YT] Batch translate failed:', res.ok ? 'empty' : res.error);
      }
    });
  };

  const syncFromTranscript = (): void => {
    if (!currentPlayer || !enabled || !cues.length) return;
    const video = currentPlayer.querySelector('video');
    if (!video) return;

    const idx = findCueIndex(cues, video.currentTime);
    if (idx === activeCueIdx) return;
    activeCueIdx = idx;

    if (idx === -1) {
      overlay.clear();
      const nextIdx = cues.findIndex((c) => c.start >= video.currentTime);
      if (nextIdx !== -1) prefetchAround(nextIdx);
      return;
    }

    const text = cues[idx].text;
    const cached = transCache.get(text);
    overlay.mount(currentPlayer);
    overlay.render(text, cached ?? '', (word, sentence, rect) => {
      if (!video.paused) video.pause();
      card.show(word, sentence, rect, 'en', 'vi');
    });

    if (cached === undefined && !inflight.has(text)) {
      requestTranslation(text);
    }
    prefetchAround(idx);
  };

  const unbindVideoEvents = (): void => {
    if (boundVideo) {
      boundVideo.removeEventListener('timeupdate', syncFromTranscript);
      boundVideo.removeEventListener('seeked', syncFromTranscript);
      boundVideo = null;
    }
    if (syncTimer !== null) {
      window.clearInterval(syncTimer);
      syncTimer = null;
    }
  };

  const startTranscriptLoop = (): void => {
    unbindVideoEvents();
    const video = currentPlayer?.querySelector('video') ?? null;
    if (video) {
      boundVideo = video;
      video.addEventListener('timeupdate', syncFromTranscript);
      video.addEventListener('seeked', syncFromTranscript);
    } else {
      syncTimer = window.setInterval(syncFromTranscript, 250);
    }
  };

  const applyTranscriptCues = (loadedCues: TranscriptCue[], vid: string, source: string): void => {
    if (vid !== activeVideoId || !loadedCues.length) return;
    console.info(`[EchoLine YT] Loaded ${loadedCues.length} full-sentence cues (${source}) for ${vid}`);
    cues = loadedCues;
    overlay.setNativeHidden(currentPlayer, true);
    syncFromTranscript();
    prefetchAround(activeCueIdx >= 0 ? activeCueIdx : 0);
    startTranscriptLoop();
  };

  const tryFetchTimedTextUrl = async (rawUrl: string, vid: string): Promise<boolean> => {
    if (!rawUrl.includes('/api/timedtext') || !rawUrl.includes(`v=${vid}`)) return false;
    if (/[?&]tlang=/.test(rawUrl)) return false;
    if (fetchedTimedTextUrls.has(rawUrl)) return cues.length > 0;
    fetchedTimedTextUrls.add(rawUrl);

    try {
      const res = await fetch(rawUrl, { credentials: 'include' });
      if (!res.ok) return false;
      const parsed = parseTimedTextBody(await res.text());
      if (parsed.length) {
        applyTranscriptCues(parsed, vid, 'timedtext-resource');
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  };

  const scanPerformanceForTimedText = async (vid: string): Promise<boolean> => {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= 0; i--) {
      if (await tryFetchTimedTextUrl(entries[i].name, vid)) return true;
    }
    return false;
  };

  const triggerYouTubeTimedText = (vid: string, attempt = 0): void => {
    if (!enabled || vid !== activeVideoId || cues.length || autoToggledVideoId === vid) return;
    const btn = currentPlayer?.querySelector<HTMLButtonElement>('.ytp-subtitles-button');
    if (!btn || btn.getAttribute('aria-disabled') === 'true' || btn.style.display === 'none') {
      if (attempt < 8) {
        window.setTimeout(() => triggerYouTubeTimedText(vid, attempt + 1), 500);
      }
      return;
    }
    autoToggledVideoId = vid;

    const pressed = btn.getAttribute('aria-pressed');
    if (pressed === 'false' || pressed === null) {
      btn.click();
    } else if (pressed === 'true') {
      btn.click();
      window.setTimeout(() => {
        if (btn.getAttribute('aria-pressed') === 'false') btn.click();
      }, 200);
    }
  };

  const loadForCurrentVideo = async (): Promise<void> => {
    const vid = getCurrentVideoId();
    if (!vid || vid === activeVideoId) return;
    activeVideoId = vid;
    cues = [];
    activeCueIdx = -1;
    fetchedTimedTextUrls.clear();
    unbindVideoEvents();
    overlay.clear();

    if (!enabled) return;
    overlay.setNativeHidden(currentPlayer, true);

    if (await scanPerformanceForTimedText(vid)) return;

    sendBg<{ cues: TranscriptCue[]; source?: string }>({
      type: 'GET_YT_TRANSCRIPT',
      videoId: vid,
    }).then((res) => {
      if (vid !== activeVideoId || cues.length) return;
      if (res.ok && res.data.cues.length) {
        applyTranscriptCues(res.data.cues, vid, res.data.source || 'background');
      }
    });

    window.setTimeout(() => {
      if (vid === activeVideoId && !cues.length) {
        void scanPerformanceForTimedText(vid).then((found) => {
          if (!found && vid === activeVideoId && !cues.length) {
            console.info(`[EchoLine YT] Auto-requesting /api/timedtext via CC button for ${vid}`);
            triggerYouTubeTimedText(vid, 0);
          }
        });
      }
    }, 400);
  };

  const attachPlayer = (): void => {
    const player = document.querySelector<HTMLElement>('.html5-video-player');
    if (!player) return;
    currentPlayer = player;
    overlay.mount(player);
    if (!enabled) {
      overlay.setNativeHidden(player, false);
      overlay.clear();
      return;
    }
    void loadForCurrentVideo();
  };

  try {
    performance.setResourceTimingBufferSize?.(1000);
  } catch {
    // ignore
  }

  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const perfObs = new PerformanceObserver((list) => {
        if (!enabled || !activeVideoId || cues.length) return;
        for (const entry of list.getEntries()) {
          if (entry.name.includes('/api/timedtext') && entry.name.includes(`v=${activeVideoId}`)) {
            void tryFetchTimedTextUrl(entry.name, activeVideoId);
          }
        }
      });
      perfObs.observe({ type: 'resource', buffered: true });
    } catch {
      // ignore
    }
  }

  document.addEventListener('keydown', (e) => {
    if (!enabled || !cues.length || isTypingTarget(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const video = currentPlayer?.querySelector('video');
    if (!video) return;

    const key = e.key.toLowerCase();
    if (key !== 'a' && key !== 's' && key !== 'd') return;

    const cur = findCueIndex(cues, video.currentTime);
    let targetIdx = cur;
    if (key === 'a') {
      targetIdx = cur > 0 ? cur - 1 : Math.max(0, cues.findIndex((c) => c.start >= video.currentTime) - 1);
    } else if (key === 's') {
      targetIdx = cur !== -1 ? cur : Math.max(0, cues.findIndex((c) => c.start >= video.currentTime) - 1);
    } else {
      targetIdx = cur !== -1 ? Math.min(cues.length - 1, cur + 1) : cues.findIndex((c) => c.start > video.currentTime);
    }
    if (targetIdx >= 0 && targetIdx < cues.length) {
      e.preventDefault();
      e.stopPropagation();
      video.currentTime = cues[targetIdx].start + 0.02;
      syncFromTranscript();
    }
  });

  getSettings().then((s) => {
    enabled = s.enabled && s.ytDualSubs;
    overlay.setNativeHidden(currentPlayer, enabled);
    attachPlayer();
  });

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.ytDualSubs || changes.enabled) {
        getSettings().then((s) => {
          enabled = s.enabled && s.ytDualSubs;
          overlay.setNativeHidden(currentPlayer, enabled);
          if (!enabled) {
            unbindVideoEvents();
            overlay.clear();
          } else {
            activeVideoId = '';
            attachPlayer();
          }
        });
      }
    });
  }

  window.addEventListener('yt-navigate-finish', () => {
    activeVideoId = '';
    autoToggledVideoId = '';
    cues = [];
    fetchedTimedTextUrls.clear();
    setTimeout(attachPlayer, 350);
  });

  const bootTimer = window.setInterval(() => {
    if (document.querySelector('.html5-video-player')) {
      attachPlayer();
      window.clearInterval(bootTimer);
    }
  }, 800);
}
