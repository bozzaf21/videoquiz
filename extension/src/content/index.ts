import { getSettings } from '../shared/storage';
import { LookupCard } from './card';
import { initYouTubeDualSubs } from './youtube';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    (target as HTMLElement).isContentEditable
  );
}

function extractContextSentence(selection: Selection): string {
  const anchor = selection.anchorNode;
  if (!anchor) return '';
  const container =
    anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as HTMLElement);
  const full = (container?.textContent || '').replace(/\s+/g, ' ').trim();
  if (!full || full.length <= 240) return full;

  const selected = selection.toString().trim();
  const idx = full.toLowerCase().indexOf(selected.toLowerCase());
  if (idx === -1) return full.slice(0, 220);

  const before = full.slice(0, idx);
  const start = Math.max(
    before.lastIndexOf('. '),
    before.lastIndexOf('! '),
    before.lastIndexOf('? ')
  );
  const after = full.slice(idx + selected.length);
  const endCandidates = [after.indexOf('. '), after.indexOf('! '), after.indexOf('? ')].filter(
    (n) => n !== -1
  );
  const end = endCandidates.length ? idx + selected.length + Math.min(...endCandidates) + 1 : full.length;
  return full.slice(start === -1 ? 0 : start + 2, end).trim().slice(0, 260);
}

function normalizeSelection(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 500) return '';
  if (!/[a-zA-ZÀ-ỹ]/.test(clean)) return '';
  return clean;
}

const hostname = location.hostname.toLowerCase();

const card = new LookupCard((disabled) => {
  if (!chrome?.runtime?.id) return;
  chrome.runtime.sendMessage({
    type: 'TOGGLE_DOMAIN',
    domain: hostname,
    disabled,
  }).catch(() => {});
});

let lastTriggerAt = 0;

async function handleSelection(e: MouseEvent): Promise<void> {
  if (!chrome?.runtime?.id || !chrome?.storage?.local) return;
  if (card.containsTarget(e.target) || isEditableTarget(e.target)) return;

  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;

  const text = normalizeSelection(selection.toString());
  if (!text) return;

  // Debounce dblclick immediately following mouseup on the same word
  const now = Date.now();
  if (now - lastTriggerAt < 180) return;
  lastTriggerAt = now;

  const settings = await getSettings();
  if (!settings.enabled || settings.disabledDomains.includes(hostname)) return;

  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const sentence = extractContextSentence(selection);
  card.show(text, sentence, rect, settings.sourceLang, settings.targetLang);
}

document.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  setTimeout(() => handleSelection(e), 10);
});

document.addEventListener('mousedown', (e) => {
  if (card.isVisible() && !card.isPinned() && !card.containsTarget(e.target)) {
    card.hide();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && card.isVisible()) {
    card.hide();
  }
});

initYouTubeDualSubs(card);
