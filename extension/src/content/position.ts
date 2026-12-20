export function positionHost(host: HTMLElement, rect: DOMRect): void {
  const margin = 10;
  const hostWidth = host.offsetWidth || 348;
  const hostHeight = host.offsetHeight || 190;

  let left = rect.left + rect.width / 2 - hostWidth / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - hostWidth - 12));

  // Place above selection by default, flip below if insufficient space
  let top = rect.top - hostHeight - margin;
  if (top < 12) {
    top = rect.bottom + margin;
  }
  top = Math.max(12, Math.min(top, window.innerHeight - hostHeight - 12));

  host.style.left = `${Math.round(left)}px`;
  host.style.top = `${Math.round(top)}px`;
}

export function attachDrag(
  host: HTMLElement,
  shadowRoot: ShadowRoot,
  isPinned: () => boolean
): void {
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  shadowRoot.addEventListener('mousedown', (e) => {
    if (!isPinned()) return;
    const me = e as MouseEvent;
    const target = me.target as HTMLElement | null;
    if (!target?.closest('#el-header') || target.closest('button')) return;
    dragging = true;
    const rect = host.getBoundingClientRect();
    offsetX = me.clientX - rect.left;
    offsetY = me.clientY - rect.top;
    me.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const maxL = window.innerWidth - host.offsetWidth - 8;
    const maxT = window.innerHeight - host.offsetHeight - 8;
    host.style.left = `${Math.round(Math.max(8, Math.min(e.clientX - offsetX, maxL)))}px`;
    host.style.top = `${Math.round(Math.max(8, Math.min(e.clientY - offsetY, maxT)))}px`;
  });

  window.addEventListener('mouseup', () => {
    dragging = false;
  });
}
