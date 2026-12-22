let sharedAudio: HTMLAudioElement | null = null;
let cachedEnVoice: SpeechSynthesisVoice | null = null;
let voicesInit = false;
let requestId = 0;
let ttsTimer: number | null = null;
let fallbackTimer: number | null = null;

function pickEnglishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  cachedEnVoice =
    voices.find((v) => v.lang === 'en-US') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en-')) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    null;
  return cachedEnVoice;
}

function warmUpVoices(): void {
  if (voicesInit || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  voicesInit = true;
  pickEnglishVoice();
  if (typeof window.speechSynthesis.addEventListener === 'function') {
    window.speechSynthesis.addEventListener('voiceschanged', pickEnglishVoice);
  }
}

function clearTimers(): void {
  if (ttsTimer !== null) {
    window.clearTimeout(ttsTimer);
    ttsTimer = null;
  }
  if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

function getSharedAudio(): HTMLAudioElement {
  if (!sharedAudio) {
    sharedAudio = new Audio();
    sharedAudio.preload = 'auto';
  }
  return sharedAudio;
}

function speakWithTTS(word: string, id: number): void {
  if (id !== requestId || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  const startSpeak = () => {
    if (id !== requestId) return;
    if (synth.paused) synth.resume();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = 'en-US';
    const voice = cachedEnVoice ?? pickEnglishVoice();
    if (voice) u.voice = voice;
    synth.speak(u);
  };

  // Chromium silently drops speak() if called synchronously right after cancel().
  if (synth.speaking || synth.pending) {
    synth.cancel();
    ttsTimer = window.setTimeout(() => {
      ttsTimer = null;
      startSpeak();
    }, 30);
  } else {
    startSpeak();
  }
}

warmUpVoices();

export function speakWord(word: string, audioUrl?: string): void {
  warmUpVoices();
  clearTimers();
  const id = ++requestId;

  if (sharedAudio) {
    sharedAudio.onplaying = null;
    sharedAudio.onerror = null;
    sharedAudio.pause();
  }

  if (audioUrl) {
    const audio = getSharedAudio();
    let settled = false;

    const fallback = () => {
      if (settled || id !== requestId) return;
      settled = true;
      clearTimers();
      audio.onplaying = null;
      audio.onerror = null;
      audio.pause();
      speakWithTTS(word, id);
    };

    audio.onplaying = () => {
      if (id !== requestId) return;
      settled = true;
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };
    audio.onerror = fallback;

    if (audio.src !== audioUrl) {
      audio.src = audioUrl;
    } else {
      audio.currentTime = 0;
    }

    fallbackTimer = window.setTimeout(fallback, 2200);
    audio.play().catch(fallback);
    return;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    speakWithTTS(word, id);
  }
}
