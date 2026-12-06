(function () {
  'use strict';

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const durations = new Map([
    ['reveal', 400], ['learn', 650], ['review', 550],
    ['save', 460], ['milestone', 1050], ['complete', 1750]
  ]);
  const colors = ['var(--accent)', '#8aafdf', '#8bd9cb', '#f3ca77', '#f9e3a7', '#c7d9ee'];
  const clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
  const random = (lower, upper) => lower + Math.random() * (upper - lower);
  let active = null;

  function viewport() {
    return {
      width: document.documentElement.clientWidth,
      height: Math.min(window.innerHeight, window.visualViewport?.height || window.innerHeight)
    };
  }

  function visibleSurface(element, view) {
    if (!element?.isConnected || !element.getBoundingClientRect) return null;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(view.width, rect.right);
    const bottom = Math.min(view.height, rect.bottom);
    if (right <= left || bottom <= top) return null;
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible') return null;
    return {element, rect, left, top, right, bottom, radius: style.borderRadius};
  }

  function placeHalo(halo, surface) {
    halo.hidden = !surface;
    if (!surface) return;
    const {rect, radius} = surface;
    Object.assign(halo.style, {
      left: rect.left + 'px', top: rect.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px', borderRadius: radius
    });
  }

  function particle(fragment, shape, color, size, start, crest, end, duration, delay, spin) {
    const piece = document.createElement('i');
    piece.className = 'workbook-effect-particle';
    piece.dataset.shape = shape;
    const properties = {
      '--piece-x': start.x + 'px', '--piece-y': start.y + 'px',
      '--crest-x': (crest.x - start.x) + 'px', '--crest-y': (crest.y - start.y) + 'px',
      '--end-x': (end.x - start.x) + 'px', '--end-y': (end.y - start.y) + 'px',
      '--piece-size': size + 'px', '--piece-color': color, '--piece-spin': spin + 'deg',
      '--piece-duration': duration + 'ms', '--piece-delay': delay + 'ms'
    };
    for (const [name, value] of Object.entries(properties)) piece.style.setProperty(name, value);
    fragment.append(piece);
  }

  function celebrate(layer, kind, surface, view) {
    const complete = kind === 'complete';
    const compact = view.width <= 440 || view.height <= 470;
    const margin = 10;
    const point = (x, y) => ({
      x: clamp(x, margin, view.width - margin),
      y: clamp(y, margin, view.height - margin)
    });
    const center = surface
      ? point((surface.left + surface.right) / 2, (surface.top + surface.bottom) / 2)
      : point(view.width / 2, view.height * .46);
    const width = surface ? surface.right - surface.left : view.width * .58;
    const height = surface ? surface.bottom - surface.top : view.height * .42;
    const stretchX = Math.max(28, Math.min(width * .42, view.width * .38));
    const stretchY = Math.max(24, Math.min(height * .40, view.height * .38));
    const fragment = document.createDocumentFragment();
    const stars = complete ? (compact ? 10 : 14) : (compact ? 10 : 16);

    for (let index = 0; index < stars; index++) {
      const angle = (index / stars) * Math.PI * 2 - .25;
      const x = Math.cos(angle) * stretchX;
      const y = Math.sin(angle) * stretchY;
      const start = point(center.x + x * .68, center.y + y * .60);
      const crest = point(center.x + x * 1.06, center.y + y * 1.05);
      const end = point(center.x + x * 1.27, center.y + y * 1.18 + 7);
      const color = colors[index % 3 ? 4 : 2];
      particle(fragment, index % 3 ? 'spark' : 'dot', color, random(5, 13),
        start, crest, end, random(610, 850), (index % 5) * 27, random(-70, 70));
    }

    if (complete) {
      const pieces = compact ? 36 : 54;
      for (let index = 0; index < pieces; index++) {
        const side = index % 2 ? -1 : 1;
        const start = point(center.x + side * stretchX * .86 + random(-12, 12),
          center.y + random(-22, 22));
        const crest = point(start.x + random(-.85, .85) * stretchX * 1.55,
          start.y - random(.16, .39) * view.height);
        const end = point(crest.x + random(-.30, .30) * stretchX,
          Math.max(crest.y + 24, center.y + random(.16, .42) * view.height));
        const shape = index % 7 === 0 ? 'dot' : index % 5 === 0 ? 'diamond' : 'ribbon';
        particle(fragment, shape, colors[index % colors.length], random(4, compact ? 8 : 10),
          start, crest, end, random(1080, 1480), (index % 9) * 18, random(-560, 560));
      }
    }
    layer.append(fragment);
  }

  function stop() {
    if (!active) return;
    const {layer, timer, cancelAlignment} = active;
    active = null;
    clearTimeout(timer);
    cancelAlignment();
    layer.remove();
  }

  function play(kind, anchor) {
    if (document.hidden || motion.matches || !durations.has(kind)) return false;
    const duration = durations.get(kind);
    const view = viewport();
    if (view.width < 30 || view.height < 30) return false;
    const card = document.getElementById('card');
    const surface = visibleSurface(anchor, view) || visibleSurface(card, view);
    const celebration = kind === 'complete' || kind === 'milestone';
    if (!surface && !celebration) return false;

    stop();
    const layer = document.createElement('div');
    layer.className = 'workbook-effect-layer';
    layer.dataset.kind = kind;
    layer.setAttribute('aria-hidden', 'true');
    layer.style.setProperty('--effect-duration', duration + 'ms');
    let cancelAlignment = () => {};
    if (surface) {
      const halo = document.createElement('div');
      halo.className = 'workbook-effect-halo';
      placeHalo(halo, surface);
      layer.append(halo);
      let frame = 0;
      const align = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          placeHalo(halo, visibleSurface(surface.element, viewport()));
        });
      };
      window.addEventListener('scroll', align, {capture: true, passive: true});
      window.addEventListener('resize', align, {passive: true});
      cancelAlignment = () => {
        window.removeEventListener('scroll', align, true);
        window.removeEventListener('resize', align);
        cancelAnimationFrame(frame);
      };
    }
    if (celebration) celebrate(layer, kind, surface, view);
    const host = surface?.element.closest('dialog[open], .cf-back.show') || document.body;
    host.append(layer);
    active = {layer, cancelAlignment, timer: setTimeout(stop, duration + 60)};
    return true;
  }

  motion.addEventListener?.('change', () => { if (motion.matches) stop(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('pagehide', stop);
  window.WorkbookEffects = Object.freeze({play, stop});
})();
