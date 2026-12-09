import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement,
        opts: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState: { PLAYING: number; PAUSED: number; ENDED: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayerInstance {
  seekTo: (sec: number, allowSeekAhead?: boolean) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

export interface YouTubePlayerHandle {
  playSegment: (start: number, end: number) => void;
  togglePlay: () => void;
  pause: () => void;
  setRate: (rate: number) => void;
}

interface Props {
  youtubeId: string;
  loop: boolean;
  onTimeUpdate?: (sec: number) => void;
  onPlayStateChange?: (playing: boolean) => void;
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeAPI(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

export const YouTubePlayer = forwardRef<YouTubePlayerHandle, Props>(
  ({ youtubeId, loop, onTimeUpdate, onPlayStateChange }, ref) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const readyRef = useRef(false);
    const boundsRef = useRef<{ start: number; end: number } | null>(null);
    const pendingPlayRef = useRef<{ start: number; end: number } | null>(null);
    const suppressSyncUntilRef = useRef(0);
    const loopRef = useRef(loop);
    loopRef.current = loop;

    useImperativeHandle(ref, () => ({
      playSegment(start, end) {
        const paddedStart = Math.max(0, start - 0.22);
        const stopAt = end - paddedStart > 0.6 ? end - 0.16 : end;
        boundsRef.current = { start: paddedStart, end: stopAt };
        suppressSyncUntilRef.current = Date.now() + 450;
        if (readyRef.current && playerRef.current) {
          playerRef.current.seekTo(paddedStart, true);
          playerRef.current.playVideo();
        } else {
          pendingPlayRef.current = { start: paddedStart, end: stopAt };
        }
      },
      togglePlay() {
        if (!readyRef.current || !playerRef.current) return;
        const state = playerRef.current.getPlayerState();
        if (state === 1) playerRef.current.pauseVideo();
        else playerRef.current.playVideo();
      },
      pause() {
        if (readyRef.current && playerRef.current) playerRef.current.pauseVideo();
      },
      setRate(rate) {
        if (readyRef.current && playerRef.current) playerRef.current.setPlaybackRate(rate);
      },
    }));

    useEffect(() => {
      let cancelled = false;
      let timer: number | undefined;

      loadYouTubeAPI().then(() => {
        if (cancelled || !hostRef.current || !window.YT?.Player) return;
        hostRef.current.innerHTML = '';
        const mount = document.createElement('div');
        hostRef.current.appendChild(mount);

        playerRef.current = new window.YT.Player(mount, {
          videoId: youtubeId,
          playerVars: {
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
          },
          events: {
            onReady: () => {
              readyRef.current = true;
              if (pendingPlayRef.current && playerRef.current) {
                const pending = pendingPlayRef.current;
                pendingPlayRef.current = null;
                boundsRef.current = pending;
                suppressSyncUntilRef.current = Date.now() + 450;
                playerRef.current.seekTo(pending.start, true);
                playerRef.current.playVideo();
              }
            },
            onStateChange: (e) => {
              onPlayStateChange?.(e.data === 1);
            },
          },
        });

        timer = window.setInterval(() => {
          const p = playerRef.current;
          if (!readyRef.current || !p) return;
          if (p.getPlayerState() !== 1) return;
          if (Date.now() < suppressSyncUntilRef.current) return;
          const now = p.getCurrentTime();
          const b = boundsRef.current;
          if (b) {
            if (now >= b.end) {
              if (loopRef.current) {
                suppressSyncUntilRef.current = Date.now() + 450;
                p.seekTo(b.start, true);
              } else {
                p.pauseVideo();
                boundsRef.current = null;
              }
            }
            return;
          }

          onTimeUpdate?.(now);
        }, 50);
      });

      return () => {
        cancelled = true;
        if (timer) window.clearInterval(timer);
        readyRef.current = false;
        playerRef.current?.destroy();
        playerRef.current = null;
      };
    }, [youtubeId]);

    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-sm">
        <div ref={hostRef} className="w-full h-full [&>iframe]:w-full [&>iframe]:h-full" />
      </div>
    );
  }
);
YouTubePlayer.displayName = 'YouTubePlayer';
