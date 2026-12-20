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

function cleanWordToken(token: string): string {
  return token.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '');
}

export class YtSubtitleOverlay {
  private host: HTMLElement | null = null;
  private enEl: HTMLElement | null = null;
  private viEl: HTMLElement | null = null;

  constructor() {
    if (!document.getElementById(STYLE_ID)) {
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
  }

  public setNativeHidden(player: HTMLElement | null, hidden: boolean): void {
    document.documentElement.classList.toggle(HIDE_CLASS, hidden);
    player?.classList.toggle(HIDE_CLASS, hidden);
  }

  public mount(player: HTMLElement): void {
    if (this.host && player.contains(this.host)) return;
    this.host?.remove();
    this.host = document.createElement('div');
    this.host.id = OVERLAY_ID;
    const shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = YT_CSS;
    shadow.appendChild(style);

    const box = document.createElement('div');
    box.className = 'el-yt-box';

    this.enEl = document.createElement('div');
    this.enEl.className = 'el-yt-en';
    this.enEl.style.display = 'none';

    this.viEl = document.createElement('div');
    this.viEl.className = 'el-yt-vi';

    box.append(this.enEl, this.viEl);
    shadow.appendChild(box);
    player.appendChild(this.host);
  }

  public clear(): void {
    if (this.enEl) {
      this.enEl.innerHTML = '';
      this.enEl.style.display = 'none';
    }
    if (this.viEl) {
      this.viEl.textContent = '';
    }
  }

  public setVietnamese(text: string): void {
    if (this.viEl) {
      this.viEl.textContent = text;
    }
  }

  public render(
    enText: string,
    viText: string,
    onWordClick: (word: string, sentence: string, rect: DOMRect) => void
  ): void {
    if (!this.enEl || !this.viEl) return;
    this.enEl.innerHTML = '';
    this.enEl.style.display = 'inline-block';

    for (const part of enText.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        this.enEl.appendChild(document.createTextNode(' '));
        continue;
      }
      const cleaned = cleanWordToken(part);
      if (!cleaned || !/[a-zA-Z]/.test(cleaned)) {
        this.enEl.appendChild(document.createTextNode(part));
        continue;
      }
      const span = document.createElement('span');
      span.className = 'el-yt-word';
      span.textContent = part;
      span.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onWordClick(cleaned, enText, span.getBoundingClientRect());
      });
      this.enEl.appendChild(span);
    }

    this.viEl.textContent = viText;
  }
}
