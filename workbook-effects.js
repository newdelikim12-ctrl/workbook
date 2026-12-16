(function () {
  'use strict';

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const durations = new Map([
    ['deck-open', 510], ['start', 780],
    ['reveal', 400], ['learn', 650], ['review', 550],
    ['save', 460], ['milestone', 1050], ['complete', 1750]
  ]);
  const startup = new Set(['deck-open', 'start']);
  const celebrations = new Set(['milestone', 'complete']);
  const colors = ['var(--accent)', 'var(--info)', 'var(--success)', 'var(--reward)', 'var(--text-title)'];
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

  function watchViewport(update) {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    window.addEventListener('scroll', schedule, {capture: true, passive: true});
    window.addEventListener('resize', schedule, {passive: true});
    schedule();
    return () => {
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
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

  function startSparkles(layer, surface, view) {
    const width = surface.right - surface.left;
    const height = surface.bottom - surface.top;
    const edge = Math.min(height * .16, 14);
    const travel = Math.min(width * .12, 40);
    const count = view.width <= 440 || view.height <= 470 ? 5 : 8;
    const fragment = document.createDocumentFragment();
    const point = (x, y) => ({
      x: clamp(x, 8, view.width - 8),
      y: clamp(y, 8, view.height - 8)
    });

    for (let index = 0; index < count; index++) {
      const upper = index % 2 === 0;
      const rowPosition = (Math.floor(index / 2) + 1) / (Math.ceil(count / 2) + 1);
      const x = surface.left + width * (upper ? rowPosition : 1 - rowPosition);
      const y = upper ? surface.top + edge : surface.bottom - edge;
      const driftX = upper ? travel : -travel;
      const driftY = upper ? -edge : edge;
      particle(fragment, index % 3 === 0 ? 'spark' : 'dot', upper ? 'var(--effect-edge)' : 'var(--effect-wash)',
        index % 3 === 0 ? 9 : 5, point(x, y),
        point(x + driftX * .6, y + driftY * 1.1), point(x + driftX, y + driftY * 1.8),
        530, Math.floor(index / 2) * 55, upper ? 52 : -52);
    }
    layer.append(fragment);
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
      const color = index % 3 ? 'var(--effect-edge)' : 'var(--effect-wash)';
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
    const cleanup = active;
    active = null;
    cleanup?.();
  }

  function renderEffect(kind, surface, view) {
    stop();
    const duration = durations.get(kind);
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
      cancelAlignment = watchViewport(() => placeHalo(halo, visibleSurface(surface.element, viewport())));
    }
    if (celebrations.has(kind)) celebrate(layer, kind, surface, view);
    else if (kind === 'start') startSparkles(layer, surface, view);
    const host = surface?.element.closest('dialog[open], .cf-back.show') || document.body;
    host.append(layer);
    const timer = setTimeout(stop, duration + 60);
    active = () => {
      clearTimeout(timer);
      cancelAlignment();
      layer.remove();
    };
  }

  function waitForStartup(kind, anchor, card) {
    if (![anchor, card].some(element => element?.isConnected && element.getClientRects?.().length)) return false;
    stop();
    let settleTimer;
    // Wait for the smooth scroll to settle so the sparks originate on the visible card.
    const cancelAlignment = watchViewport(() => {
      clearTimeout(settleTimer);
      const view = viewport();
      if (!visibleSurface(anchor, view) && !visibleSurface(card, view)) return;
      settleTimer = setTimeout(() => {
        if (motion.matches || document.hidden) {
          stop();
          return;
        }
        const finalView = viewport();
        const surface = visibleSurface(anchor, finalView) || visibleSurface(card, finalView);
        if (surface) renderEffect(kind, surface, finalView);
      }, 72);
    });
    const deadline = setTimeout(stop, 1400);
    active = () => {
      clearTimeout(deadline);
      clearTimeout(settleTimer);
      cancelAlignment();
    };
    return true;
  }

  function play(kind, anchor) {
    if (document.hidden || motion.matches || !durations.has(kind)) return false;
    const view = viewport();
    if (view.width < 30 || view.height < 30) return false;
    const card = document.getElementById('card');
    const surface = visibleSurface(anchor, view) || visibleSurface(card, view);
    if (!surface && !celebrations.has(kind)) {
      return startup.has(kind) && waitForStartup(kind, anchor, card);
    }
    renderEffect(kind, surface, view);
    return true;
  }

  motion.addEventListener?.('change', () => { if (motion.matches) stop(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('pagehide', stop);
  window.WorkbookEffects = Object.freeze({play, stop});
})();
