// Big pictures shown smaller than they are (hero art, tile art, screenshots),
// made ready in workers (pictureworker.js) and shown as a canvas: the page's
// main thread never decodes or scales them, the canvas keeps its pixels (a
// view that comes back doesn't decode its pictures again while the frame
// waits), and they never become the page's own images, which Chromium
// "parks" on disk when unused: scrolling the library through 59 games' art
// then waited on that, up to 1.2 s (debug mode trace, parkable_image.cc).

const ok = typeof Worker === 'function' && typeof OffscreenCanvas === 'function';
// A few workers, so a row of tiles fills in together.
const POOL = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 4)));
const workers = []; // { w, job }
const queue = []; // { msg, resolve, wanted }
let nextId = 0;
let broken = false;
let idleTimer = 0;

function startWorker() {
  const slot = { w: null, job: null };
  try {
    slot.w = new Worker(new URL('../pictureworker.js', import.meta.url));
  } catch {
    broken = true;
    return null;
  }
  slot.w.onmessage = (e) => {
    const job = slot.job;
    slot.job = null;
    if (job && job.msg.id === e.data.id) job.resolve(e.data.error ? null : e.data);
    pump();
  };
  slot.w.onerror = () => {
    // The worker script can't run here: everything falls back.
    broken = true;
    const job = slot.job;
    slot.job = null;
    if (job) job.resolve(null);
    for (const j of queue.splice(0)) j.resolve(null);
  };
  workers.push(slot);
  return slot;
}

function pump() {
  clearTimeout(idleTimer);
  if (broken) {
    // No worker can run here any more: nothing waits on the queue for ever.
    for (const j of queue.splice(0)) j.resolve(null);
    return;
  }
  while (queue.length && !broken) {
    let slot = workers.find((s) => !s.job);
    if (!slot && workers.length < POOL) slot = startWorker();
    if (!slot) break;
    const job = queue.shift();
    // Gone from the screen meanwhile (scrolled past): asked again when it comes back.
    if (job.wanted && !job.wanted()) {
      job.resolve('skipped');
      continue;
    }
    slot.job = job;
    slot.w.postMessage(job.msg);
  }
  // The workers (their own JavaScript engines, ~10 MB each) go when they've had
  // nothing to do for a while; the next picture starts one again.
  if (!queue.length && workers.every((s) => !s.job)) {
    idleTimer = setTimeout(() => {
      if (queue.length || workers.some((s) => s.job)) return;
      for (const s of workers.splice(0)) s.w.terminate();
    }, 15000);
  }
}

/*
 * A picture on the page is a canvas the browser may take the pixels of: a
 * window in the background, a GPU reset, memory pressure. Canvas content is
 * authoritative (the browser keeps what was drawn and puts it back on the
 * screen by itself), but a picture that is only a handled-over image bitmap
 * isn't, and it came back as a white card: the whole picture went white, not
 * see-through — nothing was left to upload again.
 *
 * So a picture is drawn into its canvas here rather than handed over as a
 * bitmap (paintBitmap), and the canvas is looked at again now and then: an 16
 * × 16 copy of it says empty (no pixel at all) or flat white (no picture in
 * it either way), and the copy is compared to the one taken right after the
 * picture was put there — a card that came back as something else is filled
 * again.
 */
const watch = new Set(); // { canvas, again, giveUp, painted, sig, tries }
let probe = null;
let sweep = 0;
let soon = 0;

const THUMB = 16;
const RETRIES = 3;

/**
 * A 16 × 16 copy of the canvas: how many cells hold a pixel, their brightness,
 * and each cell's (0 for a see-through one). null when it can't be read.
 */
function thumb(canvas) {
  if (!canvas.width || !canvas.height) return null;
  if (!probe) probe = document.createElement('canvas');
  probe.width = THUMB;
  probe.height = THUMB;
  try {
    const g = probe.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, THUMB, THUMB);
    g.drawImage(canvas, 0, 0, THUMB, THUMB);
    const d = g.getImageData(0, 0, THUMB, THUMB).data;
    const lum = new Uint8Array(THUMB * THUMB);
    let opaque = 0;
    let sum = 0;
    let min = 255;
    let max = 0;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      if (!d[i + 3]) continue;
      const v = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      lum[p] = v;
      opaque++;
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { opaque, mean: opaque ? sum / opaque : 0, spread: max - min, lum };
  } catch {
    // Not readable here (a canvas that refuses the copy): leave it alone.
    return null;
  }
}

/** What is wrong with what the canvas holds, if anything: 'empty' or 'white'. */
function damage(t) {
  if (!t) return null;
  if (!t.opaque) return 'empty'; // every pixel taken back
  // A white card: one flat, bright value over the whole canvas. Artwork under
  // it can be pale too (a white logo on nothing), but never over the whole
  // canvas — that leaves cells the picture doesn't cover.
  if (t.opaque >= THUMB * THUMB * 0.9 && t.mean >= 244 && t.spread <= 6) return 'white';
  return null;
}

/** The canvas no longer holds the picture that was put there (mean distance). */
function drifted(a, b) {
  if (!a || !b || !a.lum || !b.lum || !a.opaque || !b.opaque) return false;
  let sum = 0;
  for (let i = 0; i < a.lum.length; i++) sum += Math.abs(a.lum[i] - b.lum[i]);
  return sum / a.lum.length > 20;
}

function onScreen(el) {
  const r = el.getBoundingClientRect();
  return r.bottom > -300 && r.top < innerHeight + 300 && r.right > -300 && r.left < innerWidth + 300;
}

/** Draw `bmp` into `canvas`, which then owns the pixels (and can be refilled). */
const MAX_2D_PIXELS = 12000000;
export function paintBitmap(canvas, bmp) {
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  if (bmp.width * bmp.height > MAX_2D_PIXELS) {
    // Too big to keep a copy of in the page: handed over as is (and only that
    // canvas is then at the mercy of a dropped texture — nothing here is).
    canvas.getContext('bitmaprenderer').transferFromImageBitmap(bmp);
    return;
  }
  const g = canvas.getContext('2d');
  if (!g) {
    canvas.getContext('bitmaprenderer').transferFromImageBitmap(bmp);
    return;
  }
  g.drawImage(bmp, 0, 0);
  bmp.close();
}

/** Fill it again, or give up on it after a few tries in a row. */
function ask(entry) {
  if (!entry.canvas.isConnected) {
    watch.delete(entry);
    return;
  }
  entry.tries++;
  if (entry.tries > RETRIES) {
    if (entry.giveUp) {
      watch.delete(entry);
      entry.giveUp();
      return;
    }
    // Nothing better to put there (the hero): keep asking now and then.
    entry.tries = 0;
  }
  entry.again();
}

/** Fill again whatever is blank, white or no longer what was put there. */
export function repairPictures() {
  let asked = 0;
  for (const e of [...watch]) {
    if (!e.canvas.isConnected) {
      watch.delete(e);
      continue;
    }
    // Made while the window was in the background: its box was never reported,
    // so it never started. Now is the time.
    if (!e.painted) {
      ask(e);
      asked++;
      continue;
    }
    if (document.hidden || !onScreen(e.canvas)) continue;
    const t = thumb(e.canvas);
    if (damage(t) || drifted(e.sig, t)) {
      ask(e);
      asked++;
    }
  }
  return asked;
}

let streak = 0;
function sweepLoop() {
  sweep = 0;
  if (!watch.size) return; // the next picture starts it again
  const asked = document.hidden ? 0 : repairPictures();
  // Something was empty: look again soon, in case the browser took it back
  // straight away (a screen that is still out of sight), then leave it alone
  // for a while so a covered screen cannot turn into a decode loop.
  streak = asked ? streak + 1 : 0;
  sweep = setTimeout(sweepLoop, asked && streak <= 3 ? 8000 : 30000);
}

/**
 * Have `canvas` filled again by `again()` if its pixels go missing (or come
 * back as a white card), and `giveUp()` when that never sticks. Returns the
 * two calls the filler makes: `painted()` once it has put a picture there,
 * `drop()` when the canvas is given up by the caller's own decision.
 */
export function keepCanvas(canvas, again, giveUp = null) {
  const entry = { canvas, again, giveUp, painted: false, sig: null, tries: 0 };
  watch.add(entry);
  if (!sweep) sweep = setTimeout(sweepLoop, 30000);
  return {
    painted() {
      entry.painted = true;
      const t = thumb(canvas);
      if (damage(t)) {
        // Drawn, yet not there: the compositor may not have caught up with
        // this frame. Look again in a moment, then fill it again.
        setTimeout(() => {
          if (!entry.canvas.isConnected) watch.delete(entry);
          else if (damage(thumb(entry.canvas))) ask(entry);
        }, 1200);
        return;
      }
      entry.sig = t;
      entry.tries = 0;
    },
    drop() {
      watch.delete(entry);
    },
  };
}

// A window coming back is the moment its canvases were emptied.
function wake() {
  if (soon) return;
  soon = setTimeout(() => {
    soon = 0;
    repairPictures();
  }, 250);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) wake();
});
window.addEventListener('focus', wake);
window.addEventListener('pageshow', wake);

/**
 * { bmp, tint } for url, scaled to `width`, to cover `cover` or fit in
 * `contain` ([w, h] device pixels); null when it can't be done here (the
 * caller falls back), 'skipped' when `wanted()` said no before it started.
 */
export function preparePicture(url, { width = 0, cover = null, contain = null, tint = false, wanted = null } = {}) {
  if (!ok || broken) return Promise.resolve(null);
  return new Promise((resolve) => {
    queue.push({ msg: { id: ++nextId, url: new URL(url, location.href).href, width, cover, contain, tint }, resolve, wanted });
    pump();
  });
}

export function picturesSupported() {
  return ok && !broken;
}

/**
 * Fill a canvas (styled like the <img> it stands for: object-fit etc.) with
 * url once it has a box: scaled to cover it (fit 'cover', times `margin` for
 * art that is shown scaled up) or to fit in it ('contain'). `lazy`: only while
 * it is on or near the screen. `fallback()` when it can't be done.
 */
export function fillPicture(canvas, url, { lazy = false, fit = 'cover', margin = 1, fallback = null } = {}) {
  let near = !lazy;
  let box = null;
  let busy = false;
  let done = false;
  let gone = false;
  const measure = () => {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) box = { width: r.width, height: r.height };
    return !!box;
  };
  const fail = () => {
    if (gone) return;
    gone = true;
    done = true;
    stop();
    kept.drop();
    if (fallback) fallback();
    else {
      const img = document.createElement('img');
      img.className = canvas.className;
      img.alt = '';
      img.decoding = 'async';
      img.src = url;
      if (canvas.isConnected) canvas.replaceWith(img);
    }
  };
  const paint = (bmp) => paintBitmap(canvas, bmp);
  const visible = () => !lazy || near || onScreen(canvas);
  const go = () => {
    if (gone || busy) return;
    if (!visible()) return;
    if (!box && !measure()) return; // not laid out yet
    busy = true;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = [Math.max(1, Math.round(box.width * dpr * margin)), Math.max(1, Math.round(box.height * dpr * margin))];
    preparePicture(url, { [fit === 'contain' ? 'contain' : 'cover']: size, wanted: () => visible() && canvas.isConnected }).then((r) => {
      busy = false;
      if (r === 'skipped') return; // asked again once it's back on screen
      if (!r) return fail();
      if (!canvas.isConnected) {
        // Replaced meanwhile (the view was rebuilt).
        r.bmp.close();
        done = true;
        stop();
        kept.drop();
        return;
      }
      done = true;
      stop();
      try {
        paint(r.bmp);
      } catch {
        if (r.bmp.width) r.bmp.close();
        return fail();
      }
      kept.painted();
    }).catch(() => {
      // A canvas that can't take the bitmap must not stay empty: the <img> (or
      // the caller's own fallback) takes over.
      busy = false;
      if (!done) fail();
    });
  };
  // Pixels the browser took back: put them there again, at the size the box
  // had when it was first filled (a tile the layout never reported has to be
  // measured now). A canvas that keeps coming back wrong gives way to the
  // <img> (a white card is worse than a picture the compositor draws itself).
  const kept = keepCanvas(
    canvas,
    () => {
      if (gone) return;
      if (!box) measure();
      done = false;
      go();
    },
    () => fail()
  );
  const ro = new ResizeObserver((entries) => {
    const b = entries[entries.length - 1].contentRect;
    if (!b.width || !b.height) return; // not shown yet
    box = { width: b.width, height: b.height };
    go();
  });
  const io = lazy
    ? new IntersectionObserver(
        (entries) => {
          near = entries[entries.length - 1].isIntersecting;
          go();
        },
        { rootMargin: '50%' }
      )
    : null;
  const stop = () => {
    ro.disconnect();
    if (io) io.disconnect();
  };
  ro.observe(canvas);
  if (io) io.observe(canvas);
}
