# Game artwork on the tiles (and why it turned into a white card)

Every square in the home carousel, the library grid and search is a `.tile-art`
element built by `renderer/js/ui/tiles.js` from the files in
`artwork/<game id>/` (served over `app://art/…`).

## How a tile is drawn

1. `tileArt()` picks the first artwork the tile style asks for — `grid` →
   `hero` + `logo` composite → `capsule` → `banner` → `hero` — and gives the
   element that artwork's URL.
2. `ui/pictures.js` loads and scales it in a worker (`pictureworker.js`), then
   draws the finished bitmap into a `<canvas>` — `paintBitmap()`: a 2D context
   and `drawImage` for everything up to 12 M pixels, `bitmaprenderer` above.
3. If a file is missing or cannot be read, the tile moves on to the next
   artwork in the list; when none is left it becomes `placeholder(game)` — the
   game's name on a gradient made from the game's name — never an empty square.
   A tile left as a placeholder looks again every 15 s (`HEAL_MS`), so a file
   that finishes downloading fills it without a restart.

The canvas is worth the trouble: a 3840 × 1240 hero decoded as an `<img>` cost
~17 MB a tile and made scrolling wait up to 1.2 s while Chromium parked the
data (see the comment at the top of `ui/pictures.js`).

## Why the tiles went white

Reported: the tiles are right at first and become white cards a while later.
The white was measured on a screenshot of the home screen: the background
canvas under it read 190-230 grey (a white card seen through `.ta-shade`) and
the logo canvas read 255 everywhere. Both canvases held *flat white*, not
nothing.

The cause was in `pictureworker.js`: it handed the decoded picture over as a
bitmap made by `OffscreenCanvas.transferToImageBitmap()`, and the page filled
the canvas with `transferFromImageBitmap()`. That chain is zero-copy on
purpose, which also means the pixels live **only in a GPU texture** — there is
no copy anywhere to upload again. When the compositor frees that texture (a
window in the background, a GPU reset, VRAM pressure — a 3200 × 1440 screen
with 3584 px heroes is under pressure the whole time), Chromium has nothing to
restore and paints an opaque white card instead. The canvas still reports its
size, and reading it back still returns the *retained bitmap*, so the repair
code saw a healthy canvas and never redrew it.

## What the launcher does about it

Three layers, in order of how often they matter:

1. **The canvas owns its pixels.** The worker now hands over the decoded
   `ImageBitmap` as it is, and the page draws it into a 2D canvas
   (`paintBitmap`). Chromium keeps an authoritative copy of a 2D canvas and
   puts the picture back by itself after a texture is dropped, so the reported
   white card can't happen this way any more. The bitmap is closed right after
   the draw, so no extra copy is kept.
2. **The pictures are looked at again.** `keepCanvas` remembers every canvas it
   filled and a 16 × 16 copy of what was drawn there; `repairPictures()` checks
   it:

   | When | Where |
   |---|---|
   | A screen comes up (router transition, +700 ms) | `js/app.js` → `repairPictures()` |
   | The window is shown again / focused | `visibilitychange`, `focus`, `pageshow` |
   | The PC wakes from sleep | `watchWake` in `js/app.js` |
   | Every 30 s while the screen is up (8 s after a repair found something, backing off after three tries) | `sweepLoop` |

   A canvas counts as damaged when the copy holds no opaque pixel (`empty`),
   when it is one flat bright value over the whole canvas (`white` — artwork
   can be pale, but only over part of the canvas, so the cells a picture
   doesn't cover give it away), or when the copy no longer resembles the one
   taken at paint time (`drifted`). Damaged and never-filled canvases are
   filled again — the worker decodes from the HTTP cache, so it is a few tens
   of milliseconds, not a download. A canvas that came back wrong straight
   after being painted is checked once more after 1.2 s.
3. **The `<img>` takes over.** A canvas that keeps coming back wrong after
   three tries in a row is replaced by the `<img>` it stands for
   (`fillPicture`'s fallback), which the compositor draws from the image file
   itself — a picture the browser cannot get wrong, at the cost of the decode
   `ui/pictures.js` was written to avoid.

Two things keep a gap from ever looking like a broken card: the container keeps
a gradient made from the game's name (`.tile-art`, inline style), and the
placeholder puts the name on it. So the worst case is a coloured tile for a
moment, then the artwork again. The hero background (`ui/herobg.js`) uses the
same `paintBitmap` and the same repair.

## Checking it

```bash
npm start
```

- Start the launcher and wait for the welcome screen to close: every tile shows
  artwork, not a blank card.
- In DevTools, hand a tile a white card — the exact failure that was reported:

  ```js
  const c = document.querySelector('.carousel .tile.sel canvas');
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  ```

  Within a second (on the next focus or screen change; at most 30 s) the real
  picture is back, with no reload. `c.getContext('2d').getImageData(…)` shows
  the artwork, not 255 everywhere.

- Take the pixels back instead — the other shape of the same failure:

  ```js
  const c = document.querySelector('.carousel .tile.sel canvas');
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
  ```

  The tile shows the game's gradient for a moment, then the artwork.

- Minimise the launcher for a minute, restore it, focus it: artwork is back
  within a second.
- `grep -c "transferFromImageBitmap" renderer/js/ui/pictures.js` is 0 apart from
  the oversized-canvas branch; the hero and the tiles are 2D canvases
  (`c.getContext('2d') !== null`).
