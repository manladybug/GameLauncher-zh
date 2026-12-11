// Big pictures made ready off the page's main thread (ui/pictures.js): load,
// decode, scale to the size they're shown at and, when asked, pick the tint
// colour here, and hand back a finished bitmap.
//
// Done on the page, a 3840 × 1240 hero was decoded twice and scaled on the
// main thread (createImageBitmap of an <img>): a 40-55 ms frame 130 ms after
// every move on Home. A full-size screenshot on Home's captures card was
// decoded again (~20 ms) each time Home came back, and the frame waited.

/** The picture's colour, darkened for use under text ("r, g, b"). */
async function tintOf(bmp) {
  const small = await createImageBitmap(bmp, { resizeWidth: 24, resizeHeight: 12, resizeQuality: 'low' });
  const c = new OffscreenCanvas(24, 12);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(small, 0, 0);
  small.close();
  const d = x.getImageData(0, 0, 24, 12).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const w = 1 + (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 40;
    r += d[i] * w;
    g += d[i + 1] * w;
    b += d[i + 2] * w;
    n += w;
  }
  const k = 0.38;
  return `${Math.round((r / n) * k)}, ${Math.round((g / n) * k)}, ${Math.round((b / n) * k)}`;
}

self.onmessage = async (e) => {
  const { id, url, width, cover, contain, tint } = e.data;
  try {
    // A file WebView2 won't serve from a mapped folder: through the app
    // protocol instead (as bridge.js does for pictures on the page).
    const m = /^https:\/\/([a-z]+)\.ps5launcher\.example\//.exec(url);
    const alt = m ? `http://app.localhost/${m[1]}/${url.slice(m[0].length)}` : null;
    let res = await fetch(url).catch((err) => {
      if (!alt) throw err;
      return null;
    });
    if (alt && !(res && res.ok)) res = await fetch(alt);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const full = await createImageBitmap(await res.blob());
    // width: about that wide; cover: [w, h] just big enough to fill that box;
    // contain: [w, h] as big as fits in it. Never larger than the picture is.
    let scale = width
      ? width / full.width
      : cover
        ? Math.max(cover[0] / full.width, cover[1] / full.height)
        : Math.min(contain[0] / full.width, contain[1] / full.height);
    scale = Math.min(1, scale);
    let bmp = full;
    if (scale < 1) {
      const w = Math.max(1, Math.round(full.width * scale));
      const h = Math.max(1, Math.round(full.height * scale));
      bmp = await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      full.close();
    }
    const colour = tint ? await tintOf(bmp).catch(() => null) : undefined;
    // Handed over as the bitmap that came out of the decoder: it still holds
    // its pixels, so a page canvas can be filled from it again after the
    // browser took the picture away (ui/pictures.js). Going through
    // `transferToImageBitmap` here made a bitmap that lives only in a GPU
    // texture: nothing to upload again once that texture was dropped, and the
    // canvas was drawn as an opaque white card (a 3200 x 1440 screen, hero
    // art of 3584 px: evicted within seconds).
    self.postMessage({ id, bmp, tint: colour }, [bmp]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
