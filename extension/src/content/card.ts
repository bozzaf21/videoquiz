import cardCss from './card.css';
import { formatPosVi } from '../shared/pos';
import type {
  BgRequest,
  BgResponse,
  ContextExplainResult,
  LangCode,
  LookupResult,
} from '../shared/types';
import { attachDrag, positionHost } from './position';

const ICON_PIN = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
const ICON_CLOSE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const ICON_SPEAKER = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_SPARKLE = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"/></svg>`;

async function sendBg<T>(msg: BgRequest): Promise<BgResponse<T>> {
  if (!chrome?.runtime?.id) {
    return { ok: false, error: 'Extension vừa cập nhật. Vui lòng tải lại trang (F5).' };
  }
  try {
    return (await chrome.runtime.sendMessage(msg)) as BgResponse<T>;
  } catch {
    return { ok: false, error: 'Extension vừa cập nhật. Vui lòng tải lại trang (F5).' };
  }
}

function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function speakWord(word: string, audioUrl?: string, lang: LangCode = 'en'): void {
  if (audioUrl) {
    const audio = new Audio(audioUrl);
    audio.play().catch(() => speakTts(word, lang));
    return;
  }
  speakTts(word, lang);
}

function speakTts(text: string, lang: LangCode): void {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = lang === 'vi' ? 'vi-VN' : 'en-US';
  utter.rate = 0.95;
  window.speechSynthesis.speak(utter);
}

export class LookupCard {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private cardEl: HTMLElement;
  private pinned = false;
  private currentWord = '';
  private currentSentence = '';
  private lastRect: DOMRect | null = null;
  private sourceLang: LangCode = 'en';
  private targetLang: LangCode = 'vi';
  private lastResult: LookupResult | null = null;
  private aiData: ContextExplainResult | null = null;
  private aiError = '';
  private aiLoading = false;
  private saved = false;
  private saving = false;
  private isSentenceMode = false;
  private sentenceTrans = '';
  private showSentenceTrans = false;
  private sentenceTransLoading = false;
  private lookupSeq = 0;

  constructor(private readonly onDomainToggle: (disabled: boolean) => void) {
    this.host = document.createElement('div');
    this.host.id = 'echoline-lookup-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = cardCss;
    this.shadow.appendChild(style);

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'el-card';
    this.shadow.appendChild(this.cardEl);

    document.documentElement.appendChild(this.host);
    attachDrag(this.host, this.shadow, () => this.pinned);
    this.hide();
  }

  public isPinned(): boolean {
    return this.pinned;
  }

  public isVisible(): boolean {
    return this.host.style.display !== 'none';
  }

  public containsTarget(target: EventTarget | null): boolean {
    return target === this.host || (target instanceof Node && this.shadow.contains(target));
  }

  public show(
    word: string,
    sentence: string,
    rect: DOMRect,
    sl: LangCode,
    tl: LangCode
  ): void {
    this.currentWord = word;
    this.currentSentence = sentence;
    this.lastRect = rect;
    this.sourceLang = sl;
    this.targetLang = tl;
    this.lastResult = null;
    this.aiData = null;
    this.aiError = '';
    this.aiLoading = false;
    this.saved = false;
    this.saving = false;
    this.isSentenceMode = word.split(' ').length > 5 || word.length > 60;
    this.sentenceTrans = '';
    this.showSentenceTrans = false;
    this.sentenceTransLoading = false;

    this.host.style.display = 'block';
    this.render({ loading: true });

    if (!this.pinned) {
      positionHost(this.host, rect);
    }

    if (this.isSentenceMode) {
      this.fetchSentenceOnly(rect);
    } else {
      this.fetchLookup(rect);
    }
  }

  public hide(): void {
    this.host.style.display = 'none';
  }

  private async fetchSentenceOnly(rect?: DOMRect): Promise<void> {
    const seq = ++this.lookupSeq;
    const res = await sendBg<{ translation: string }>({
      type: 'TRANSLATE',
      text: this.currentWord,
    });
    if (seq !== this.lookupSeq) return;

    if (!res.ok) {
      this.render({ error: res.error });
    } else {
      this.sentenceTrans = res.data.translation || '';
      this.render({});
    }
    if (rect && !this.pinned) {
      positionHost(this.host, rect);
    }
  }

  private async handleToggleSentenceTrans(): Promise<void> {
    if (this.sentenceTransLoading) return;
    if (this.showSentenceTrans) {
      this.showSentenceTrans = false;
      this.render({});
      this.reposition();
      return;
    }
    this.showSentenceTrans = true;
    const existing = this.lastResult?.sentenceTranslation?.trim();
    if (existing) {
      this.sentenceTrans = existing;
      this.render({});
      this.reposition();
      return;
    }
    if (this.sentenceTrans) {
      this.render({});
      this.reposition();
      return;
    }
    const targetSentence = this.currentSentence || this.currentWord;
    this.sentenceTransLoading = true;
    this.render({});
    this.reposition();
    const res = await sendBg<{ translation: string }>({
      type: 'TRANSLATE',
      text: targetSentence,
    });
    this.sentenceTransLoading = false;
    this.sentenceTrans = res.ok
      ? res.data.translation || 'Không dịch được câu này.'
      : res.error;
    this.render({});
    this.reposition();
  }

  private async fetchLookup(rect?: DOMRect): Promise<void> {
    const seq = ++this.lookupSeq;
    const res = await sendBg<LookupResult>({
      type: 'LOOKUP',
      word: this.currentWord,
      sentence: this.currentSentence,
      sl: this.sourceLang,
      tl: this.targetLang,
    });
    if (seq !== this.lookupSeq) return;

    if (!res.ok) {
      this.render({ error: res.error });
    } else {
      this.lastResult = res.data;
      this.render({});
      const wordToCheck =
        this.sourceLang === 'vi' && res.data.viMeaning ? res.data.viMeaning : res.data.word;
      void sendBg<{ saved: boolean }>({ type: 'CHECK_VOCAB', word: wordToCheck }).then((chk) => {
        if (seq !== this.lookupSeq || !chk.ok || !chk.data.saved || this.saved) return;
        this.saved = true;
        this.render({});
      });
    }
    if (rect && !this.pinned) {
      positionHost(this.host, rect);
    }
  }

  private async handleAiExplain(): Promise<void> {
    if (this.aiLoading) return;
    if (this.aiData) {
      this.aiData = null;
      this.render({});
      this.reposition();
      return;
    }
    this.aiLoading = true;
    this.aiError = '';
    this.render({});

    const res = await sendBg<ContextExplainResult>({
      type: 'CONTEXT_EXPLAIN',
      word: this.currentWord,
      sentence: this.currentSentence,
    });
    this.aiLoading = false;
    if (!res.ok) {
      this.aiError = res.error;
    } else if (!res.data?.explanation && !res.data?.sentenceTranslation && !res.data?.examples?.length) {
      this.aiError = 'Server chưa trả về dữ liệu giải thích AI. Kiểm tra bản build EchoLine trên Orange Pi Lite.';
    } else {
      this.aiData = res.data;
    }
    this.render({});
    this.reposition();
  }

  private reposition(): void {
    if (this.lastRect && !this.pinned) {
      positionHost(this.host, this.lastRect);
    }
  }

  private async handleSave(): Promise<void> {
    if (this.saving || this.saved || !this.lastResult) return;
    this.saving = true;
    this.render({});

    const data = this.lastResult;
    const res = await sendBg({
      type: 'SAVE_VOCAB',
      payload: {
        word: this.sourceLang === 'vi' && data.viMeaning ? data.viMeaning : data.word,
        phonetic: data.phonetic || '',
        part_of_speech: data.partOfSpeech || '',
        meaning: data.definitions?.[0]?.definition || '',
        vi_meaning: this.sourceLang === 'vi' ? data.word : data.viMeaning || '',
        audio_url: data.audioUrl || '',
        example_sentence: this.currentSentence || '',
      },
    });
    this.saving = false;
    if (res.ok) {
      this.saved = true;
    } else {
      this.aiError = res.error;
    }
    this.render({});
    this.reposition();
  }

  private swapLangs(): void {
    const prevSl = this.sourceLang;
    this.sourceLang = this.targetLang;
    this.targetLang = prevSl;
    if (chrome?.storage?.local) {
      chrome.storage.local.set({ sourceLang: this.sourceLang, targetLang: this.targetLang });
    }
    this.lastResult = null;
    this.aiData = null;
    this.aiError = '';
    this.saved = false;
    this.render({ loading: true });
    this.fetchLookup();
  }

  private render(state: { loading?: boolean; error?: string }): void {
    const srcLabel = this.sourceLang === 'en' ? '🇬🇧 English ▾' : '🇻🇳 Tiếng Việt ▾';
    const tgtLabel = this.targetLang === 'vi' ? '🇻🇳 Tiếng Việt ▾' : '🇬🇧 English ▾';

    this.cardEl.className = this.pinned ? 'el-card pinned' : 'el-card';

    let bodyHtml = '';
    if (state.loading) {
      bodyHtml = `
        <div class="el-word-row">
          <span class="el-word" style="${this.isSentenceMode ? 'font-size:14px;font-weight:600;' : ''}">${escapeHtml(this.currentWord)}</span>
        </div>
        <div class="el-loading"><span class="el-spinner"></span><span>${this.isSentenceMode ? 'Đang dịch câu...' : 'Đang tra từ...'}</span></div>
      `;
    } else if (state.error) {
      bodyHtml = `
        <div class="el-word-row">
          <span class="el-word" style="${this.isSentenceMode ? 'font-size:14px;font-weight:600;' : ''}">${escapeHtml(this.currentWord)}</span>
        </div>
        <div class="el-error">${escapeHtml(state.error)}</div>
      `;
    } else if (this.isSentenceMode) {
      bodyHtml = `
        <div class="el-word-row" style="align-items:flex-start;justify-content:space-between;">
          <div class="el-sent-orig">${escapeHtml(this.currentWord)}</div>
          <button type="button" class="el-speak-btn" id="el-speak-sent" title="Nghe phát âm câu" aria-label="Nghe phát âm câu">${ICON_SPEAKER}</button>
        </div>
        <div class="el-sent-box">
          <div class="el-sent-result">${escapeHtml(this.sentenceTrans || 'Không dịch được câu này.')}</div>
        </div>
      `;
    } else if (this.lastResult) {
      const r = this.lastResult;
      const posVi = formatPosVi(r.partOfSpeech);
      const synonyms = (r.synonyms || []).slice(0, 5);
      const synHtml = synonyms.length
        ? `<div class="el-synonyms">≈ ${synonyms
            .map(
              (s) =>
                `<button type="button" class="el-syn-btn" data-syn="${escapeHtml(s)}">${escapeHtml(s)}</button>`
            )
            .join(' · ')}</div>`
        : '';

      const phrase = r.phraseInSentence?.trim();
      const phraseHtml =
        phrase && phrase.toLowerCase() !== r.word.toLowerCase()
          ? `<div class="el-phrase-row"><span>Cụm trong câu:</span><button type="button" class="el-phrase-btn" data-phrase="${escapeHtml(phrase)}">${escapeHtml(phrase)}</button></div>`
          : '';

      let aiPanelHtml = '';
      if (this.aiError) {
        aiPanelHtml = `<div class="el-error">${escapeHtml(this.aiError)}</div>`;
      } else if (this.aiData) {
        const examplesHtml = (this.aiData.examples || [])
          .slice(0, 2)
          .map(
            (ex) =>
              `<li><span>${escapeHtml(ex.en)}</span><span class="vi">${escapeHtml(ex.vi)}</span></li>`
          )
          .join('');
        aiPanelHtml = `
          <div class="el-ai-panel">
            <p class="el-ai-text">${escapeHtml(this.aiData.explanation || '')}</p>
            ${
              this.aiData.sentenceTranslation
                ? `<p class="el-ai-tr">${escapeHtml(this.aiData.sentenceTranslation)}</p>`
                : ''
            }
            ${examplesHtml ? `<ul class="el-ai-examples">${examplesHtml}</ul>` : ''}
          </div>
        `;
      }

      const sentTransHtml = this.showSentenceTrans
        ? `<div class="el-sent-box">${
            this.sentenceTransLoading
              ? '<span style="color:#64748b;">Đang dịch câu...</span>'
              : escapeHtml(this.sentenceTrans)
          }</div>`
        : '';

      const cefr = r.level?.trim().toUpperCase() || '';
      const cefrHtml = /^(A1|A2|B1|B2|C1|C2)$/.test(cefr)
        ? `<span class="el-cefr-badge el-cefr-${cefr.toLowerCase()}" title="Trình độ CEFR">${cefr}</span>`
        : '';

      bodyHtml = `
        <div class="el-word-row">
          <span class="el-word">${escapeHtml(r.word)}</span>
          ${cefrHtml}
          <button type="button" class="el-speak-btn" id="el-speak" title="Nghe phát âm" aria-label="Nghe phát âm">${ICON_SPEAKER}</button>
        </div>
        ${r.phonetic ? `<div class="el-ipa">${escapeHtml(r.phonetic)}</div>` : ''}
        <div class="el-meaning-row">
          <div class="el-meaning-main">
            ${posVi ? `<span class="el-pos-badge">${escapeHtml(posVi)}</span>` : ''}
            <span class="el-vi-meaning">${escapeHtml(r.viMeaning || 'Chưa có nghĩa')}</span>
          </div>
          <div class="el-btn-group">
            ${
              this.currentSentence || r.sentenceTranslation
                ? `<button type="button" class="el-sent-toggle" id="el-sent-toggle" title="Dịch cả câu">Dịch câu</button>`
                : ''
            }
            <button type="button" class="el-ai-btn" id="el-ai" ${this.aiLoading ? 'disabled' : ''}>
              ${ICON_SPARKLE}
              <span>${this.aiLoading ? '...' : 'AI'}</span>
            </button>
          </div>
        </div>
        ${synHtml}
        ${phraseHtml}
        ${sentTransHtml}
        ${aiPanelHtml}
      `;
    }

    this.cardEl.innerHTML = `
      <div class="el-header" id="el-header">
        <div class="el-lang-pair">
          <button type="button" class="el-lang-btn" id="el-swap-src" title="Đổi chiều dịch">${srcLabel}</button>
          <span class="el-arrow">→</span>
          <button type="button" class="el-lang-btn" id="el-swap-tgt" title="Đổi chiều dịch">${tgtLabel}</button>
        </div>
        <div class="el-actions">
          <button type="button" class="el-icon-btn ${this.pinned ? 'active' : ''}" id="el-pin" title="${this.pinned ? 'Bỏ ghim' : 'Ghim'}" aria-label="Ghim">${ICON_PIN}</button>
          <button type="button" class="el-icon-btn" id="el-close" title="Đóng (Esc)" aria-label="Đóng">${ICON_CLOSE}</button>
        </div>
      </div>
      ${bodyHtml}
      <div class="el-footer">
        <label class="el-checkbox-label">
          <input type="checkbox" id="el-disable-site" />
          <span>Không tự động dịch web này</span>
        </label>
        ${
          this.isSentenceMode
            ? ''
            : `<button type="button" class="el-save-btn ${this.saved ? 'saved' : ''}" id="el-save" ${!this.lastResult || this.saving || this.saved ? 'disabled' : ''}>
                <span>${this.saved ? '✓ Đã lưu' : this.saving ? 'Đang lưu...' : '+ Thêm vào bộ từ'}</span>
              </button>`
        }
      </div>
    `;

    this.cardEl.querySelector('#el-close')?.addEventListener('click', () => {
      this.pinned = false;
      this.hide();
    });
    this.cardEl.querySelector('#el-pin')?.addEventListener('click', () => {
      this.pinned = !this.pinned;
      this.render({});
    });
    this.cardEl.querySelector('#el-swap-src')?.addEventListener('click', () => this.swapLangs());
    this.cardEl.querySelector('#el-swap-tgt')?.addEventListener('click', () => this.swapLangs());
    this.cardEl.querySelector('#el-speak')?.addEventListener('click', () => {
      if (this.lastResult) {
        speakWord(
          this.sourceLang === 'vi' && this.lastResult.viMeaning
            ? this.lastResult.viMeaning
            : this.lastResult.word,
          this.lastResult.audioUrl,
          this.sourceLang === 'vi' ? 'en' : 'en'
        );
      }
    });
    this.cardEl.querySelector('#el-speak-sent')?.addEventListener('click', () => {
      speakTts(this.currentWord, this.sourceLang);
    });
    this.cardEl.querySelector('#el-sent-toggle')?.addEventListener('click', () => {
      this.handleToggleSentenceTrans();
    });
    this.cardEl.querySelector('#el-ai')?.addEventListener('click', () => this.handleAiExplain());
    this.cardEl.querySelector('#el-save')?.addEventListener('click', () => this.handleSave());
    this.cardEl.querySelector('#el-disable-site')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.onDomainToggle(checked);
      if (checked) {
        this.pinned = false;
        this.hide();
      }
    });

    this.cardEl.querySelectorAll<HTMLButtonElement>('.el-syn-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const syn = btn.dataset.syn;
        if (!syn) return;
        this.currentWord = syn;
        this.lastResult = null;
        this.aiData = null;
        this.aiError = '';
        this.saved = false;
        this.render({ loading: true });
        this.fetchLookup();
      });
    });

    this.cardEl.querySelectorAll<HTMLButtonElement>('.el-phrase-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const phrase = btn.dataset.phrase;
        if (!phrase) return;
        this.currentWord = phrase;
        this.lastResult = null;
        this.aiData = null;
        this.aiError = '';
        this.saved = false;
        this.render({ loading: true });
        this.fetchLookup();
      });
    });
  }
}
