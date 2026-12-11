// Square game tile artwork, shared by the home carousel, library and search.

import { h, escapeHtml, hashHue } from '../util.js';
import { icon } from '../icons.js';
import { artUrl, state } from '../state.js';
import { t } from '../i18n.js';
import { fillPicture, picturesSupported } from './pictures.js';

// Watch visible artwork only; detached/offscreen tiles must not keep retrying.
const imageLoaders = new WeakMap();
const artworkObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) imageLoaders.get(entry.target)?.visible(entry.isIntersecting);
}, { rootMargin: '200px' });

// A request that failed is tried once more with a fresh URL (a file being
// replaced under us); then the tile moves on to its next artwork (tileArt
// below). A tile left with nothing but its name is looked at again this often,
// while it is on screen, so a file that comes back (a refresh still
// downloading, a slow disk) fills it without a restart.
const FAST_RETRIES = 1;
const HEAL_MS = 15000;

function img(src, cls, onFail = null) {
  // Attach handlers before assigning src, including for cached local artwork.
  const el = h('img', { class: cls, alt: '', decoding: 'async', loading: 'lazy' });
  let visible = false;
  let failed = false;
  let finished = false;
  let retries = 0;
  let timer;
  const clear = () => { clearTimeout(timer); timer = null; };
  const updateBroken = () => {
    const art = el.closest('.tile-art');
    if (art) art.classList.toggle('broken', [...art.querySelectorAll('img')].some((image) => image.dataset.artFailed === 'true'));
  };
  const stop = () => {
    clear();
    finished = true;
    artworkObserver.unobserve(el);
    imageLoaders.delete(el);
  };
  const schedule = () => {
    clear();
    if (!visible || finished) return;
    // Give an in-flight request time to finish; back off after explicit errors.
    timer = setTimeout(retry, failed ? 500 * (2 ** retries) : 12000);
  };
  const retry = () => {
    timer = null;
    if (!el.isConnected) { stop(); return; }
    if (!visible || finished) return;
    if (el.complete && el.naturalWidth > 0) { loaded(); return; }
    if (retries >= FAST_RETRIES) {
      // Out of attempts here: the caller puts something else on the tile
      // rather than leaving a hole in it.
      el.dataset.artFailed = 'true';
      updateBroken();
      stop();
      if (onFail) onFail();
      return;
    }
    retries++;
    failed = false;
    const url = new URL(src, document.baseURI);
    // Keep artVersion and bypass a cached failed response for this attempt.
    url.searchParams.set('artRetry', String(retries));
    el.loading = 'eager';
    el.src = url.href;
    schedule();
  };
  const loaded = () => {
    if (!el.naturalWidth) return;
    delete el.dataset.artFailed;
    updateBroken();
    stop();
  };
  el.addEventListener('load', loaded);
  el.addEventListener('error', () => {
    if (finished) return;
    failed = true;
    el.dataset.artFailed = 'true';
    updateBroken();
    schedule();
  });
  imageLoaders.set(el, {
    visible(value) {
      if (!el.isConnected) { stop(); return; }
      visible = value;
      if (value && el.complete && el.naturalWidth > 0) loaded();
      else if (value) schedule();
      else clear();
    },
  });
  el.src = src;
  artworkObserver.observe(el);
  return el;
}

/*
 * Tile art as a canvas filled from a worker (ui/pictures.js), scaled to the
 * tile: a hero is 3840 × 1240 and a logo 1280 × 720, and as <img> Chromium
 * decoded each at full size (~17 MB a tile) and parked their data on disk when
 * unused. Scrolling the library through 59 games then waited on that, up to
 * 1.2 s at a time (debug mode). `margin`: art shown scaled up (focus, the
 * composite's zoom) keeps its sharpness. Without workers, the <img> above.
 */
function art(src, cls, { fit = 'cover', margin = 1.1, onFail = null } = {}) {
  if (!picturesSupported()) return img(src, cls, onFail);
  const c = h('canvas', { class: cls });
  fillPicture(c, src, {
    lazy: true,
    fit,
    margin,
    // Not this artwork, then: the same <img> path decides when to give up.
    fallback: () => {
      if (!c.parentNode) return;
      c.replaceWith(img(src, cls, onFail));
    },
  });
  return c;
}

export function placeholder(game) {
  const hue = hashHue(game.name);
  const iconUrl = artUrl(game, 'icon');
  return h(
    'div',
    {
      class: 'tile-art placeholder',
      style: { background: `linear-gradient(140deg, hsl(${hue} 55% 36%), hsl(${(hue + 50) % 360} 60% 16%))` },
    },
    iconUrl ? img(iconUrl, 'ph-icon') : null,
    h('div', { class: 'ph-name', html: escapeHtml(game.name) })
  );
}

/** Build the artwork element for a game tile according to the tile style. */
export function tileArt(game, style = state.settings.tileStyle || 'auto') {
  const grid = artUrl(game, 'grid');
  const hero = artUrl(game, 'hero');
  const logo = artUrl(game, 'logo');
  const capsule = artUrl(game, 'capsule');
  const banner = artUrl(game, 'banner');

  // Rebuilt from the top when a tile is filled again after a wait (`heal`
  // below); the counter also keeps a cached failed response from being reused.
  let heal = 0;
  const url = (src) => (heal ? src + (src.includes('?') ? '&' : '?') + `artHeal=${heal}` : src);

  // The tile's own colour, under the artwork: a canvas whose pixels the
  // browser took back (a window in the background: ui/pictures.js puts them
  // there again) reads as the game's surface rather than as an empty card.
  const hue = hashHue(game.name);
  const surface = { background: `linear-gradient(140deg, hsl(${hue} 40% 24%), hsl(${(hue + 50) % 360} 45% 9%))` };

  const composite = (fail) =>
    hero && logo
      ? h(
          'div',
          { class: 'tile-art composite', style: surface },
          art(url(hero), 'ta-bg', { margin: 1.27, onFail: fail }),
          h('div', { class: 'ta-shade' }),
          art(url(logo), 'ta-logo', { fit: 'contain', onFail: fail })
        )
      : null;
  const cover = (src, pos = 'center', fail = null) =>
    src ? h('div', { class: `tile-art cover pos-${pos}`, style: surface }, art(url(src), 'ta-img', { onFail: fail })) : null;

  const orders = {
    auto: [(fail) => (grid ? cover(grid, 'center', fail) : null), composite, (fail) => cover(capsule, 'top', fail), (fail) => cover(banner, 'center', fail), (fail) => cover(hero, 'center', fail)],
    hero: [composite, (fail) => cover(capsule, 'top', fail), (fail) => cover(banner, 'center', fail), (fail) => (grid ? cover(grid, 'center', fail) : null)],
    capsule: [(fail) => cover(capsule, 'top', fail), composite, (fail) => cover(banner, 'center', fail)],
    banner: [(fail) => cover(banner, 'center', fail), composite, (fail) => cover(capsule, 'top', fail)],
    grid: [(fail) => (grid ? cover(grid, 'center', fail) : null), composite, (fail) => cover(capsule, 'top', fail), (fail) => cover(banner, 'center', fail)],
  };
  const list = orders[style] || orders.auto;

  // A tile always shows something. If the artwork chosen for the style can't be
  // read (a file written a moment ago, a refresh that replaced it), the next
  // artwork in the list is used, and the last resort is the game's own colour
  // and name — never an empty square.
  const build = (i) => {
    for (let n = i; n < list.length; n++) {
      let el = null;
      let gone = false;
      const fail = () => {
        if (gone) return;
        gone = true;
        const swap = () => {
          if (!el || !el.isConnected) return false;
          el.replaceWith(build(n + 1));
          return true;
        };
        // A failure can arrive before the tile is in the page.
        if (!swap()) requestAnimationFrame(swap);
      };
      el = list[n](fail);
      if (el) return el;
    }
    const ph = placeholder(game);
    ph.classList.add('broken');
    // Still nothing: look again later, while the tile is on screen.
    healLater(ph);
    return ph;
  };

  const onScreen = (el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > -200 && r.top < innerHeight + 200 && r.right > -200 && r.left < innerWidth + 200;
  };
  const healLater = (ph) => {
    setTimeout(() => {
      if (!ph.isConnected) return;
      if (!onScreen(ph)) { healLater(ph); return; }
      heal++;
      const next = build(0);
      if (next !== ph) ph.replaceWith(next);
      else healLater(ph);
    }, HEAL_MS);
  };

  if (!grid && !hero && !logo && !capsule && !banner) return placeholder(game);
  return build(0);
}

export function specialArt(kind) {
  if (kind === 'library') {
    return h('div', { class: 'tile-art special library-art', html: icon('psLibrary') });
  }
  if (kind === 'explore') {
    return h('div', { class: 'tile-art special explore-art', html: icon('explore') });
  }
  if (kind === 'store') {
    return h('div', { class: 'tile-art special store-art', html: icon('bag') });
  }
  if (kind === 'media') {
    return h('div', { class: 'tile-art special media-art', html: icon('music') });
  }
  if (kind === 'add') {
    return h('div', { class: 'tile-art special add-art', html: icon('plus') });
  }
  return h('div', { class: 'tile-art special' });
}
