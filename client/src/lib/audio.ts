export function speakWord(word: string, audioUrl?: string): void {
  const speakTTS = () => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(word);
      u.lang = 'en-US';
      window.speechSynthesis.speak(u);
    }
  };

  if (audioUrl) {
    const audio = new Audio(audioUrl);
    audio.onerror = speakTTS;
    audio.play().catch(speakTTS);
    return;
  }

  speakTTS();
}
