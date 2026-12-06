// An overlay scrollbar for narrow areas such as the sidebar, where a native track would take width from the content.
// The area hides its own scrollbar (.overlay-scroll) and gets a thin thumb drawn over its right edge, placed as the
// next sibling in the area's positioned parent. The thumb shows and fades with the app's other scrollbars
// (web/scrollbars.ts adds .cc-scroll-active to the area) and can be dragged; wheel, keys and touch scroll natively.
// An area whose bottom sits under an overlay (the sidebar menu under the floating plan card) says so with
// scroll-padding-bottom; the thumb's track stops above that strip.
import type { Directive } from 'vue';

type State = { thumb: HTMLElement; update: () => void; observers: (ResizeObserver | MutationObserver)[] };
const states = new WeakMap<HTMLElement, State>();
const inset = 3;
const minThumb = 28;

function attach(area: HTMLElement) {
  area.classList.add('overlay-scroll');
  const thumb = document.createElement('div');
  thumb.className = 'overlay-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  area.after(thumb);

  let frame = 0;
  const update = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const { scrollHeight, clientHeight, scrollTop, offsetTop, offsetLeft, offsetWidth } = area;
      const range = scrollHeight - clientHeight;
      thumb.hidden = range <= 1 || !area.isConnected || clientHeight === 0;
      if (thumb.hidden) return;
      const covered = Math.min(clientHeight / 2, parseFloat(getComputedStyle(area).scrollPaddingBottom) || 0);
      const track = clientHeight - covered - inset * 2;
      const size = Math.max(minThumb, Math.round(track * (clientHeight - covered) / scrollHeight));
      const top = offsetTop + inset + Math.round((track - size) * Math.min(1, Math.max(0, scrollTop / range)));
      thumb.style.cssText = `top:${top}px;height:${size}px;left:${offsetLeft + offsetWidth - 8}px`;
    });
  };

  // Dragging the thumb moves the area by the same proportion.
  thumb.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startTop = area.scrollTop;
    const covered = Math.min(area.clientHeight / 2, parseFloat(getComputedStyle(area).scrollPaddingBottom) || 0);
    const ratio = area.scrollHeight / (area.clientHeight - covered);
    thumb.setPointerCapture(event.pointerId);
    thumb.classList.add('dragging');
    const move = (next: PointerEvent) => { area.scrollTop = startTop + (next.clientY - startY) * ratio; };
    const end = () => {
      thumb.classList.remove('dragging');
      thumb.removeEventListener('pointermove', move);
      thumb.removeEventListener('pointerup', end);
      thumb.removeEventListener('pointercancel', end);
    };
    thumb.addEventListener('pointermove', move);
    thumb.addEventListener('pointerup', end);
    thumb.addEventListener('pointercancel', end);
  });

  area.addEventListener('scroll', update, { passive: true });
  // Size changes (window, sidebar width) and content changes (groups opening, sections loading) move the thumb.
  const resize = new ResizeObserver(update);
  resize.observe(area);
  const content = new MutationObserver(update);
  content.observe(area, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  states.set(area, { thumb, update, observers: [resize, content] });
  update();
}

function detach(area: HTMLElement) {
  const state = states.get(area);
  if (!state) return;
  area.removeEventListener('scroll', state.update);
  state.observers.forEach((observer) => observer.disconnect());
  state.thumb.remove();
  states.delete(area);
}

export const vOverlayScroll: Directive<HTMLElement> = {
  mounted: attach,
  updated: (area) => states.get(area)?.update(),
  beforeUnmount: detach,
};
