import { getSettings } from '../shared/storage';
import { parseTimedTextBody } from '../shared/transcript';
import type { BgRequest, BgResponse, TranscriptCue } from '../shared/types';
import type { LookupCard } from './card';

const OVERLAY_ID = 'echoline-yt-dual-subs';
const HIDE_CLASS = 'echoline-hide-native-cc';
const STYLE_ID = 'echoline-yt-style';

const YT_CSS = `
:host {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 62px;
  z-index: 60;
  display: flex;
  justify-content: center;
  pointer-events: none;
  padding: 0 24px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}

.el-yt-box {
  max-width: min(88%, 920px);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  pointer-events: auto;
}

.el-yt-en {
  display: inline-block;
  background: rgba(10, 10, 12, 0.84);
  color: #ffffff;
  font-size: clamp(16px, 2.0vw, 23px);
  font-weight: 600;
  line-height: 1.38;
  padding: 5px 14px;
  border-radius: 8px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
}

.el-yt-word {
  cursor: pointer;
  border-radius: 4px;
  padding: 0 1px;
  transition: background 0.12s, color 0.12s;
}

.el-yt-word:hover {
  background: rgba(99, 102, 241, 0.85);
  color: #ffffff;
}

.el-yt-vi {
  display: inline-block;
  background: rgba(10, 10, 12, 0.74);
  color: #e5e7eb;
  font-size: clamp(13.5px, 1.5vw, 18.5px);
  font-weight: 400;
  line-height: 1.4;
  padding: 4px 12px;
  border-radius: 7px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
}

.el-yt-vi:empty {
  display: none;
}
`;

function injectNativeHideStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .${HIDE_CLASS} .ytp-caption-window-container,
    .${HIDE_CLASS} .caption-window,
    .${HIDE_CLASS} .ytp-caption-window-bottom {
      opacity: 0 !important;
      visibility: hidden !important;
      pointer-events: none !important;
    }
  `;
  document.head.appendChild(style);
}

function sendBg<T>(msg: BgRequest): Promise<BgResponse<T>> {
  if (!chrome?.runtime?.id) {
    return Promise.resolve({ ok: false, error: 'Extension context invalidated.' });
  }
  return (chrome.runtime.sendMessage(msg) as Promise<BgResponse<T>>).catch(() => ({
    ok: false,
    error: 'Lỗi kết nối background.',
  }));
}

function cleanWordToken(token: string): string {
  return token.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '');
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
    if (time < c.start) {
      hi = mid - 1;
    } else if (time >= c.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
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

  injectNativeHideStyle();

  const transCache = new Map<string, string>();
  const inflight = new Set<string>();
  let enabled = true;
  let cues: TranscriptCue[] = [];
  let activeVideoId = '';
  let activeCueIdx = -1;
  let lastDomText = '';
  let usingFallback = false;
  let debounceTimer: number | null = null;
  let syncTimer: number | null = null;
  let observer: MutationObserver | null = null;
  let currentPlayer: HTMLElement | null = null;
  let host: HTMLElement | null = null;
  let enEl: HTMLElement | null = null;
  let viEl: HTMLElement | null = null;

  const ensureOverlay = (player: HTMLElement): void => {
    if (host && player.contains(host)) return;
    host?.remove();
    host = document.createElement('div');
    host.id = OVERLAY_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = YT_CSS;
    shadow.appendChild(style);

    const box = document.createElement('div');
    box.className = 'el-yt-box';

    enEl = document.createElement('div');
    enEl.className = 'el-yt-en';
    enEl.style.display = 'none';

    viEl = document.createElement('div');
    viEl.className = 'el-yt-vi';

    box.append(enEl, viEl);
    shadow.appendChild(box);
    player.appendChild(host);
  };

  const clearOverlay = (): void => {
    activeCueIdx = -1;
    lastDomText = '';
    if (enEl) {
      enEl.innerHTML = '';
      enEl.style.display = 'none';
    }
    if (viEl) viEl.textContent = '';
  };

  const requestTranslation = (text: string, retry = false): void => {
    const cached = transCache.get(text);
    if (cached !== undefined) return;
    if (inflight.has(text)) return;
    inflight.add(text);

    sendBg<{ translation: string }>({ type: 'TRANSLATE', text }).then((res) => {
      inflight.delete(text);
      if (res.ok && res.data.translation) {
        transCache.set(text, res.data.translation);
        if (transCache.size > 300) {
          const oldest = transCache.keys().next().value;
          if (oldest) transCache.delete(oldest);
        }
        const activeText = usingFallback ? lastDomText : cues[activeCueIdx]?.text;
        if (viEl && activeText === text) {
          viEl.textContent = res.data.translation;
        }
      } else {
        console.warn('[EchoLine YT] Translate failed:', res.ok ? 'empty response' : res.error);
        if (!retry) {
          window.setTimeout(() => requestTranslation(text, true), 1200);
        }
      }
    });
  };

  let batchInflight = false;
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
        const activeText = usingFallback ? lastDomText : cues[activeCueIdx]?.text;
        if (viEl && activeText && transCache.has(activeText)) {
          viEl.textContent = transCache.get(activeText) || '';
        }
      } else {
        console.warn('[EchoLine YT] Batch translate failed:', res.ok ? 'empty' : res.error);
      }
    });
  };

  const renderCaption = (text: string): void => {
    if (!enEl || !viEl) return;
    enEl.innerHTML = '';
    enEl.style.display = 'inline-block';

    const parts = text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        enEl.appendChild(document.createTextNode(' '));
        continue;
      }
      const cleaned = cleanWordToken(part);
      if (!cleaned || !/[a-zA-Z]/.test(cleaned)) {
        enEl.appendChild(document.createTextNode(part));
        continue;
      }
      const span = document.createElement('span');
      span.className = 'el-yt-word';
      span.textContent = part;
      span.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const video = currentPlayer?.querySelector('video');
        if (video && !video.paused) video.pause();
        const rect = span.getBoundingClientRect();
        card.show(cleaned, text, rect, 'en', 'vi');
      });
      enEl.appendChild(span);
    }

    const cached = transCache.get(text);
    viEl.textContent = cached ?? '';
    if (cached === undefined && !inflight.has(text)) {
      requestTranslation(text);
    }
  };

  const syncFromTranscript = (): void => {
    if (!currentPlayer || !enabled || !cues.length) return;
    const video = currentPlayer.querySelector('video');
    if (!video) return;
    const idx = findCueIndex(cues, video.currentTime);
    if (idx === activeCueIdx) return;
    activeCueIdx = idx;
    if (idx === -1) {
      if (enEl) {
        enEl.innerHTML = '';
        enEl.style.display = 'none';
      }
      if (viEl) viEl.textContent = '';
      // Prefetch upcoming cue during brief pauses
      const nextIdx = cues.findIndex((c) => c.start >= video.currentTime);
      if (nextIdx !== -1) prefetchAround(nextIdx);
      return;
    }
    currentPlayer.classList.add(HIDE_CLASS);
    ensureOverlay(currentPlayer);
    renderCaption(cues[idx].text);
    prefetchAround(idx);
  };

  const syncFromDomFallback = (): void => {
    if (!currentPlayer || !enabled || !usingFallback) return;
    const segments = currentPlayer.querySelectorAll('.ytp-caption-segment');
    const text = Array.from(segments)
      .map((el) => el.textContent?.trim() || '')
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!text) {
      clearOverlay();
      return;
    }
    currentPlayer.classList.add(HIDE_CLASS);
    if (text === lastDomText) return;
    lastDomText = text;
    ensureOverlay(currentPlayer);
    renderCaption(text);
  };

  const stopDomObserver = (): void => {
    observer?.disconnect();
    observer = null;
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const startDomFallback = (): void => {
    if (!currentPlayer) return;
    usingFallback = true;
    stopDomObserver();
    observer = new MutationObserver(() => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        syncFromDomFallback();
      }, 150);
    });
    observer.observe(currentPlayer, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    syncFromDomFallback();
  };

  let boundVideo: HTMLVideoElement | null = null;
  const onVideoTimeUpdate = (): void => {
    if (usingFallback || !enabled || !cues.length) return;
    syncFromTranscript();
  };

  const unbindVideoEvents = (): void => {
    if (boundVideo) {
      boundVideo.removeEventListener('timeupdate', onVideoTimeUpdate);
      boundVideo.removeEventListener('seeked', onVideoTimeUpdate);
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
      video.addEventListener('timeupdate', onVideoTimeUpdate);
      video.addEventListener('seeked', onVideoTimeUpdate);
    } else {
      syncTimer = window.setInterval(onVideoTimeUpdate, 250);
    }
  };

  const fetchedTimedTextUrls = new Set<string>();

  const applyTranscriptCues = (loadedCues: TranscriptCue[], vid: string, source: string): void => {
    if (vid !== activeVideoId || !loadedCues.length) return;
    console.info(`[EchoLine YT] Loaded ${loadedCues.length} full-sentence cues (${source}) for ${vid}`);
    cues = loadedCues;
    usingFallback = false;
    stopDomObserver();
    currentPlayer?.classList.add(HIDE_CLASS);
    syncFromTranscript();
    if (activeCueIdx >= 0) {
      prefetchAround(activeCueIdx);
    } else if (cues.length) {
      prefetchAround(0);
    }
    startTranscriptLoop();
  };

  const tryFetchTimedTextUrl = async (rawUrl: string, vid: string): Promise<boolean> => {
    if (!rawUrl.includes('/api/timedtext') || !rawUrl.includes(`v=${vid}`)) return false;
    // Skip translated tracks (tlang=...) — we want the original source track
    if (/[?&]tlang=/.test(rawUrl)) return false;
    if (fetchedTimedTextUrls.has(rawUrl)) return cues.length > 0;
    fetchedTimedTextUrls.add(rawUrl);

    try {
      const res = await fetch(rawUrl, { credentials: 'include' });
      if (!res.ok) return false;
      const body = await res.text();
      const parsed = parseTimedTextBody(body);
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

  // Keep plenty of headroom in resource timing buffer across SPA video switches
  try {
    performance.setResourceTimingBufferSize?.(1000);
  } catch {
    // ignore
  }

  // Watch for YouTube's own /api/timedtext requests (carries valid pot & signature!)
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const perfObs = new PerformanceObserver((list) => {
        if (!enabled || !activeVideoId || (cues.length && !usingFallback)) return;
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

  let autoToggledVideoId = '';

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
      // Toggle off -> on so YouTube emits a fresh /api/timedtext request with valid pot token
      btn.click();
      window.setTimeout(() => {
        if (btn.getAttribute('aria-pressed') === 'false') {
          btn.click();
        }
      }, 200);
    }
  };

  const loadForCurrentVideo = async (): Promise<void> => {
    const vid = getCurrentVideoId();
    if (!vid || vid === activeVideoId) return;
    activeVideoId = vid;
    cues = [];
    activeCueIdx = -1;
    usingFallback = false;
    fetchedTimedTextUrls.clear();
    unbindVideoEvents();
    clearOverlay();
    stopDomObserver();

    if (!enabled) return;

    // Hide native rolling captions immediately so they never flash word-by-word while loading
    currentPlayer?.classList.add(HIDE_CLASS);

    // 1. Best & fastest: reuse YouTube's own timedtext URL (includes valid pot token)
    if (await scanPerformanceForTimedText(vid)) return;

    // 2 & 3. Race Orange Pi Lite / HTML background fetch against auto-pulsing CC button (never block on timeout)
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
    ensureOverlay(player);
    if (!enabled) {
      player.classList.remove(HIDE_CLASS);
      clearOverlay();
      return;
    }
    void loadForCurrentVideo();
  };

  // A / S / D shortcuts for sentence navigation when transcript is loaded
  document.addEventListener('keydown', (e) => {
    if (!enabled || !cues.length || usingFallback || isTypingTarget(e.target)) return;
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
    } else if (key === 'd') {
      targetIdx =
        cur !== -1
          ? Math.min(cues.length - 1, cur + 1)
          : cues.findIndex((c) => c.start > video.currentTime);
    }
    if (targetIdx >= 0 && targetIdx < cues.length) {
      e.preventDefault();
      e.stopPropagation();
      video.currentTime = cues[targetIdx].start + 0.02;
      syncFromTranscript();
    }
  });

  const setNativeHidden = (hidden: boolean): void => {
    document.documentElement.classList.toggle(HIDE_CLASS, hidden);
    currentPlayer?.classList.toggle(HIDE_CLASS, hidden);
  };

  getSettings().then((s) => {
    enabled = s.enabled && s.ytDualSubs;
    setNativeHidden(enabled);
    attachPlayer();
  });

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.ytDualSubs || changes.enabled) {
        getSettings().then((s) => {
          enabled = s.enabled && s.ytDualSubs;
          setNativeHidden(enabled);
          if (!enabled) {
            clearOverlay();
            stopDomObserver();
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
    usingFallback = false;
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
