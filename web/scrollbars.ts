// Scrollbars stay hidden until used: an area shows its thumb while it scrolls (wheel, keys, drag or touch) or while the
// cursor sits at its scroll edge, and hides it again shortly after. Styling lives in style.css (.cc-scroll-active).
const idleAfter = 900;
const edge = 18;
const timers = new WeakMap<Element, number>();
let edgeArea: Element | null = null;

function show(area: Element) {
  area.classList.add('cc-scroll-active');
  clearTimeout(timers.get(area));
  timers.set(area, window.setTimeout(() => {
    if (area === edgeArea) return;
    area.classList.remove('cc-scroll-active', 'cc-scroll-edge');
  }, idleAfter));
}

function scrollable(element: Element) {
  const style = getComputedStyle(element);
  const root = element === document.documentElement;
  const y = element.scrollHeight > element.clientHeight && (root || /auto|scroll/.test(style.overflowY));
  const x = element.scrollWidth > element.clientWidth && (root || /auto|scroll/.test(style.overflowX));
  return { x, y };
}

// The nearest scrolling area whose scrollbar the point is on or next to.
function areaAtEdge(target: Element | null, clientX: number, clientY: number): Element | null {
  for (let element = target; element; element = element.parentElement) {
    const { x, y } = scrollable(element);
    if (!x && !y) continue;
    const box = element === document.documentElement ? { right: innerWidth, bottom: innerHeight } : element.getBoundingClientRect();
    if ((y && box.right - clientX <= edge) || (x && box.bottom - clientY <= edge)) return element;
  }
  return null;
}

function leaveEdge() {
  if (!edgeArea) return;
  const area = edgeArea;
  edgeArea = null;
  area.classList.remove('cc-scroll-edge');
  show(area);
}

export function startScrollbars() {
  document.addEventListener('scroll', (event) => {
    const target = event.target;
    show(target instanceof Element ? target : document.documentElement);
  }, { capture: true, passive: true });

  let frame = 0;
  document.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const area = areaAtEdge(event.target instanceof Element ? event.target : null, event.clientX, event.clientY);
      if (area === edgeArea) return;
      leaveEdge();
      if (!area) return;
      edgeArea = area;
      area.classList.add('cc-scroll-active', 'cc-scroll-edge');
      clearTimeout(timers.get(area));
    });
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', leaveEdge);
}
