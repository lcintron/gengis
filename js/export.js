/* GenGIS - export the map as a picture or a PDF (Project → Export image or PDF…)
 * - the map, its layers and the GenGIS logo, without the map's controls (as presentation mode, less its scale); the base map's
 *   credits are always drawn small in a corner (its providers require them)
 * - PNG, JPEG (a quality) or PDF (a page size, orientation and margins; the map as a JPEG inside)
 * - 1x to 4x the screen's pixels; above 1x the base map is loaded a zoom level or two deeper, at the same scale, so
 *   its detail is real (labels and lines keep their size)
 * The map is captured with html-to-image (vendor/, MIT), loaded on first use; the PDF is written here.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const esc = MB.escapeHtml;
  const MAX_PIXELS = 16777216; // the largest canvas every browser (iOS included) can draw: about 16.7 MP
  const PAPERS = { fit: null, letter: [612, 792], legal: [612, 1008], tabloid: [792, 1224], a4: [595.28, 841.89], a3: [841.89, 1190.55] }; // points
  const PAPER_NAMES = { fit: 'Fit to the map', letter: 'Letter (8.5 × 11 in)', legal: 'Legal (8.5 × 14 in)', tabloid: 'Tabloid (11 × 17 in)', a4: 'A4 (210 × 297 mm)', a3: 'A3 (297 × 420 mm)' };
  const MARGINS = { none: 0, narrow: 18, normal: 36 }; // points (0, ¼ and ½ inch)
  const DEFAULTS = { format: 'png', scale: 2, quality: 0.9, paper: 'fit', orient: 'auto', margin: 'none', logo: true };

  const conf = () => (MB.settings.exportMap = Object.assign({}, DEFAULTS, MB.settings.exportMap));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const timeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

  /* ---------- the PDF: one page, the map as a JPEG ---------- */
  function pdfString(s) { // UTF-16 hex: any title survives
    let hex = 'FEFF';
    for (const ch of String(s)) { const c = ch.codePointAt(0); if (c > 0xffff) { const v = c - 0x10000; hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0'); } else hex += c.toString(16).padStart(4, '0'); }
    return '<' + hex.toUpperCase() + '>';
  }
  function buildPdf(jpeg, iw, ih, page, box, title) {
    const enc = new TextEncoder(), parts = [], offsets = [];
    let len = 0;
    const push = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
    const n = v => (+v.toFixed(2)).toString();
    const obj = (i, body) => { offsets[i] = len; push(i + ' 0 obj\n'); body(); push('\nendobj\n'); };
    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // %PDF-1.4, binary marker
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
    obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(page.w)} ${n(page.h)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
    obj(4, () => { push(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`); push(jpeg); push('\nendstream'); });
    const draw = `q ${n(box.w)} 0 0 ${n(box.h)} ${n(box.x)} ${n(box.y)} cm /Im0 Do Q`;
    obj(5, () => push(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    const d = new Date(), stamp = d.getUTCFullYear() + [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(v => String(v).padStart(2, '0')).join('') + 'Z';
    obj(6, () => push(`<< /Producer (GenGIS) /Title ${pdfString(title)} /CreationDate (D:${stamp}) >>`));
    const xref = len;
    push('xref\n0 7\n0000000000 65535 f \n' + [1, 2, 3, 4, 5, 6].map(i => String(offsets[i]).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  // The page (points) and where the map lies on it: the paper in its orientation, the map fitted inside the margins.
  function pageLayout(cssW, cssH, c) {
    const m = MARGINS[c.margin] || 0, aspect = cssW / cssH;
    let w, h;
    if (!PAPERS[c.paper]) { w = cssW * 0.75 + 2 * m; h = cssH * 0.75 + 2 * m; } // the map at its size on screen (96 dpi)
    else {
      [w, h] = PAPERS[c.paper];
      const land = c.orient === 'landscape' || (c.orient === 'auto' && aspect > 1);
      if (land) [w, h] = [h, w];
    }
    const bw = w - 2 * m, bh = h - 2 * m, fw = Math.min(bw, bh * aspect), fh = fw / aspect;
    return { page: { w, h }, box: { x: (w - fw) / 2, y: (h - fh) / 2, w: fw, h: fh } };
  }

  /* ---------- capturing the map ---------- */
  function loadScript(src, ready) {
    if (ready()) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = () => (ready() ? res() : rej(new Error('Could not load the exporter'))); s.onerror = () => rej(new Error('Could not load the exporter')); document.head.appendChild(s); });
  }
  const loadImage = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('image')); i.src = src; });

  /* How long tiles are waited for, in ms: those of the view, or of the sharper base map in its place - and where that
   * one does not come, those of the view a little longer (they were on their way all the while). Whatever is still
   * waited for after that, as the map is drawn, has only what is left of it, but `last` at least. (The tests shorten
   * these.) */
  const WAITS = { tiles: 20000, afterSharper: 5000, last: 1000 };

  // An export called off: what is waited for is let go of at once, and what is being drawn is not saved.
  function stopper() {
    let end;
    const over = new Promise((_, rej) => { end = rej; });
    over.catch(() => {});
    const stop = {
      canceled: false,
      cancel() { stop.canceled = true; end(new Error('Canceled')); },
      check() { if (stop.canceled) throw new Error('Canceled'); },
      wait: p => Promise.race([over, p])
    };
    return stop;
  }

  // The map with every tile of the view in it, or as near as it gets in the time given: a picture must never be a
  // half-drawn map. Answers whether it really arrived. (No longer waited for once the graphics context is lost: see
  // allIn. Nor once `enough` says that what is still to come changes nothing.)
  async function whenTilesIn(ms, stop, tell, enough) {
    const until = Date.now() + ms, lost = MB.map.timesLost();
    while (Date.now() < until && MB.map.timesLost() === lost) {
      if (MB.map.baseMapLoaded()) return true;
      const t = MB.map.baseMapTally();
      if (enough && enough(t)) return false;
      tell(t.asked - t.got - t.failed - t.canceled);
      await stop.wait(sleep(80));
    }
    return MB.map.baseMapLoaded();
  }
  // And with its relief shading, where that is on. Tiles that are known not to come are not waited for.
  async function whenReliefIn(ms, stop) {
    const until = Date.now() + ms;
    await stop.wait(MB.map.whenDrawn(1000)); // (what the view needs has been asked for by then)
    while (MB.map.reliefLoading() && Date.now() < until) await stop.wait(sleep(80));
  }
  /* Whether the deeper base map lacks an overlay somewhere the one on screen has it.
   *
   * Compared place by place, a place being a tile of the screen's and the ones k levels deeper that lie on it. One
   * that is whole on screen with every deeper tile on it short of a sublayer has lost its overlay. Some of them short
   * is no loss by itself: where a regional overlay ends, the screen's tile reaches past the covered ground, and those
   * of its children that lie outside have nothing to show. A place at the picture's edge has only some of its
   * children in it and says little (the others may be the covered ones), so those count only where not one deeper
   * tile came whole.
   *
   * It relies on what a base map says of its tiles (js/mapkit/basemap.js): shortTiles() are the ones short at this
   * moment, each with how often it has been answered, and tally.got is every answer there has been - so what is left
   * of it without the short ones is the tiles that came whole, the asking again counted in both. */
  function losesOverlay(deeper, tally, screen, k) {
    const short = deeper.shortTiles(), shortHere = new Set(screen.shortTiles().map(t => t.at)), places = new Map();
    const noneWhole = tally.got <= short.reduce((n, t) => n + t.answered, 0);
    short.forEach(t => {
      const [z, x, y] = t.at.split('/').map(Number), place = [z - k, x >> k, y >> k].join('/');
      if (!shortHere.has(place)) places.set(place, (places.get(place) || 0) + 1);
    });
    return Array.from(places.values()).some(n => noneWhole || n === Math.pow(4, k));
  }
  // The base map's credits, as plain text (they may be links). The elevation credit is left out: it belongs to the
  // readout under the pointer (js/elevation.js), and a picture has neither pointer nor readout to credit. The relief's
  // (js/terrainui.js) is another text and stays: its shading is in the picture.
  function credits() {
    const a = MB.map.attributionControl, t = document.createElement('div');
    const elev = MB.elevation && MB.elevation.creditNow ? MB.elevation.creditNow() : '';
    const parts = a && a._attributions ? Object.keys(a._attributions).filter(k => a._attributions[k] && k !== elev) : [];
    return parts.map(h => { t.innerHTML = h; return t.textContent.trim(); }).filter(Boolean).join(' · ');
  }

  // The selection as it is, and a function that brings it back (its handles stay out of the picture meanwhile).
  function keepSelection() {
    const grp = MB.selectedGroup(), multi = grp ? [] : Array.from(MB.multi), one = MB.selected;
    MB.deselect();
    const alive = l => l && l.mb && MB.map.hasLayer(l);
    return () => {
      if (grp && MB.getLayer(grp)) MB.selectGroup(grp);
      else if (multi.length > 1) multi.filter(alive).forEach(l => MB.toggleMulti(l));
      else if (alive(one)) MB.selectFeature(one);
    };
  }

  /* The map as a canvas, and whether the sharper base map made it in.
   *
   * Two pictures, one over the other. The map itself - the base map, and the lines, shapes, circles and pictures on
   * the ground - is drawn by the engine, so it is the engine's own frame, asked for at the resolution wanted
   * (MB.map.frame). Everything the app draws as HTML - pins, icons, texts, name labels, measurements - is the page,
   * so it is captured from the page by html-to-image at that same resolution, with the engine's canvas left out of
   * it: those pixels are already in the frame, and a canvas serialized into a picture of the page would come out
   * blank anyway.
   * For a picture above the screen's own density the base map is put on a level deeper for the length of the
   * capture (js/mapkit/basemap.js, sharperBaseMap), so its detail is real and not four pixels where there was one.
   * The one on screen goes back whatever happens.
   */
  // The base map the app holds, changed. Said out loud, because what follows the base map on screen - the busy pill
  // above all (js/busy.js) - listens to the one the app holds and not to the map, and would go on listening to a
  // base map that had been taken off and never say a word again.
  function holdBaseMap(base) {
    MB.baseLayer = base;
    MB.emit('basemap', MB.state.basemap);
    return base;
  }

  // The map itself and the page over it, drawn once, at the size given. Both are read from the same map in the same
  // breath; whether that map stayed the same size for the length of it is the caller's to check (see render). Null: the
  // graphics context was lost before the map was drawn. `wait`: how long what is still on its way may take, in ms.
  async function capture(c, size, status, stop, wait) {
    const map = MB.map, el = map.getContainer(), s = c.scale;
    status('Drawing the map…');
    // Everything waiting for the next frame, drawn now: the selection was let go of above, and its glow comes off
    // the map on the frame after that - which is the frame about to be read.
    if (map.drawNow) map.drawNow();
    const lost = map.timesLost();
    await stop.wait(map.whenDrawn(wait));
    if (map.timesLost() !== lost) return null;
    // The engine's own picture first, then the page over it. What it lacks is counted as it is read: tiles that came
    // during the wait are in it, and those that come later are not. (A relief tile that has come takes the engine a
    // moment to draw, so those are counted before as well.)
    const bare = () => (map.reliefMissing ? map.reliefMissing() : 0), lacks = { relief: bare(), tiles: 0 };
    const frame = await timeout(map.frame(s, 0, () => { lacks.relief += bare(); lacks.tiles = map.baseMapMissing(); }), 60000, 'Drawing the map took too long. Try a lower resolution.');
    if (!frame) return null;
    stop.check();
    // What was really drawn: a graphics driver that will not give a picture this large draws a smaller one, and the
    // page over it is then drawn to match rather than the whole thing stretched to the size that was asked for.
    const real = Math.min(s, frame.width > 0 && size.x > 0 ? frame.width / size.x : s);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(size.x * real);
    canvas.height = Math.round(size.y * real);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor || '#0b1118';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    // What the app draws as HTML, over it. The engine's canvas is left out: its pixels are the frame above, and a
    // live WebGL canvas drawn into a picture of the page is blank. The map's own furniture is left out as ever.
    const skip = n => n.tagName === 'CANVAS' ||
      (n.classList && (n.classList.contains('mb-control-container') || n.classList.contains('mb-popup-pane') || n.classList.contains('mb-handle')));
    const over = await timeout(window.htmlToImage.toCanvas(el, {
      pixelRatio: real, width: size.x, height: size.y, skipFonts: true, cacheBust: false,
      backgroundColor: 'transparent',
      filter: n => !skip(n),
      imagePlaceholder: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    }), 90000, 'Drawing the map took too long. Try a lower resolution.');
    ctx.drawImage(over, 0, 0, canvas.width, canvas.height);
    let after = 12 * real; // where the next thing in the top left corner goes
    if (c.logo) { // as presentation mode shows it: top left
      try {
        const logo = await loadImage('icons/logo-on-dark.svg');
        const h = 40 * real, w = h * (logo.naturalWidth / logo.naturalHeight || 1);
        ctx.drawImage(logo, 12 * real, 12 * real, w, h);
        after = 12 * real + w + 14 * real;
      } catch (e) { /* no logo */ }
    }
    // A picture of a map that is not north-up has to say which way north is, as any printed map does. Nothing is
    // drawn on a north-up one: the convention there is that up is north.
    if (map.getBearing && map.getBearing()) northArrow(ctx, after, 12 * real, 40 * real, map.getBearing());
    const text = credits();
    if (text) { // bottom right, small, on a dark band
      ctx.font = `${10.5 * real}px system-ui, sans-serif`;
      const pad = 4 * real, tw = Math.min(ctx.measureText(text).width, canvas.width - 2 * pad), th = 15 * real;
      ctx.fillStyle = 'rgba(11,17,24,.6)'; ctx.fillRect(canvas.width - tw - 2 * pad, canvas.height - th, tw + 2 * pad, th);
      ctx.fillStyle = '#e6ebf2'; ctx.textBaseline = 'middle'; ctx.fillText(text, canvas.width - tw - pad, canvas.height - th / 2, tw);
    }
    stop.check();
    return { canvas, scale: real, bare: lacks.relief > 0, gaps: lacks.tiles > 0 };
  }

  async function render(c, status, stop) {
    const map = MB.map, s = c.scale;
    status('Preparing…');
    await stop.wait(loadScript('vendor/html-to-image/html-to-image.js', () => !!window.htmlToImage));
    map.closePopup();
    const restore = keepSelection();
    const deeper = map.sharperBaseMap(s);
    // What the map was a picture of when this began. A project opened while it waits for tiles puts another map on
    // screen, and the picture would be of that one - saved without a word, under the name of the project that is
    // gone (see theSameMap below).
    const was = { project: MB.state.projectId || MB.state.projectName || '', basemap: MB.state.basemap };
    const theSameMap = () => (MB.state.projectId || MB.state.projectName || '') === was.project && MB.state.basemap === was.basemap;
    const onScreen = map.baseMap();
    let borrowed = null;   // the sharper base map, while it is lying over the one on screen
    let sharp = false;
    // The counts of the sharper one when it was last seen whole: what failed since is missing.
    let sharpSeen = { got: 0, failed: 0 };
    // `again`: the graphics context was lost, number `lost`, and the map fetches every tile of the view a second time.
    // Lost once more meanwhile, nothing is concluded: it is all looked at anew.
    const baseMapIn = async (again, lost) => {
      if (deeper && (borrowed || !again)) {
        const tell = n => status('Loading sharper map tiles…', false, n);
        // Over the one on screen, not in its place: the map the user is looking at stays on screen while the deeper
        // tiles come in, instead of going black for as long as that takes - which on a slow line is the whole wait.
        if (!borrowed) borrowed = holdBaseMap(map.setBaseMap(deeper, { over: true }));
        // Every one of its tiles really arrived, whole. The engine calls a source loaded the moment nothing is in
        // flight, and a tile that came back 404 is not in flight either - so past the provider's deepest level, or
        // with the device offline, this was a picture with no base map in it at all, saved without a word. A tile
        // composed one sublayer short is looked at too: a blended map whose overlay stops at this level would lose the
        // overlay and say nothing. Where the base map on screen lacks it as well - the overlay is down, or ends
        // there - the sharper map is no worse, and there is nothing to fall back to.
        // One that failed is enough to know that it is not used, whatever becomes of the others.
        const allCame = await whenTilesIn(WAITS.tiles, stop, tell, t => t.failed !== sharpSeen.failed);
        if (map.timesLost() !== lost) return;
        const tally = map.baseMapTally();
        sharp = allCame && tally.got > sharpSeen.got && tally.failed === sharpSeen.failed;
        sharpSeen = tally;
        if (sharp && tally.partial > 0) {
          const k = deeper.options.zoomOffset - (onScreen.spec.options.zoomOffset || 0);
          sharp = !losesOverlay(borrowed, tally, onScreen, k);
        }
        // Drawn in full: the one underneath stops showing through it, so what the picture holds is the sharper
        // base map and nothing of the one it was laid over.
        if (sharp) { map.coverBaseMap(borrowed); return; }
        // The screen's own level for the whole picture, rather than a map with holes in it.
        holdBaseMap(map.dropBaseMap(borrowed));
        borrowed = null;
      }
      // the map as it is, with its tiles in it (what is still missing then is told: below)
      await whenTilesIn(until - Date.now(), stop, n => status('Loading map tiles…', false, n));
    };
    // Everything the picture is made of, in: however often the context is lost on the way, but not for ever. `until`:
    // when the waiting for it ends (begun anew with the tiles, where the context was lost).
    let losses = 0, until = 0;
    const allIn = async again => {
      for (;; again = true) {
        if (again && ++losses > 5) throw new Error('The map was interrupted again and again while the picture was being made. Try again.');
        if (!map.styleReady()) status('Waiting for the map…');
        await stop.wait(map.whenBack());
        const lost = map.timesLost();
        until = Date.now() + WAITS.tiles + (deeper ? WAITS.afterSharper : 0);
        await baseMapIn(again, lost);
        if (map.timesLost() === lost && MB.terrain && (MB.terrain.relief || map.hasTerrain())) { status('Loading the terrain…'); await whenReliefIn(Math.min(5000, until - Date.now()), stop); }
        if (map.timesLost() === lost) return;
      }
    };
    // A frame that never was, because the context is lost: the page may only hear of that a moment later, and until
    // then every tile still counts as there. So that is waited for, a second at most.
    const lossTold = async lost => {
      for (let k = 0; k < 50 && map.styleReady() && map.timesLost() === lost; k++) await new Promise(r => setTimeout(r, 20));
    };
    try {
      await allIn(false);
      if (!theSameMap()) throw new Error('The map changed while the picture was being made. Nothing was saved.');
      /* One size for the whole picture.
       *
       * The engine's frame and the page over it are read one after the other, seconds apart on a large export, and
       * a window resized in between leaves the two drawn for different maps - shapes half a screen away from their
       * own labels. So the size is taken before the picture and checked after it, and the picture is made again if
       * it moved. Twice is enough: a window that is still being dragged is told so rather than saved wrong.
       */
      for (let tries = 0; tries < 2; tries++) {
        const size = map.getSize();
        const lost = map.timesLost();
        const made = await capture(c, size, status, stop, Math.min(10000, Math.max(WAITS.last, until - Date.now())));
        if (!made) { await lossTold(lost); await allIn(true); tries--; continue; }
        const now = map.getSize();
        if (!theSameMap()) throw new Error('The map changed while the picture was being made. Nothing was saved.');
        if (now.x === size.x && now.y === size.y) return Object.assign(made, { size, blurry: !!deeper && !sharp });
        status('The window changed size: drawing the map again…');
        until = Date.now() + 10000; // (it has other tiles to wait for now)
      }
      throw new Error('The window kept changing size while the picture was being made. Try again.');
    } finally {
      // The base map the user is looking at, back as it was, whatever happened - and only where it was borrowed
      // from in the first place: put back twice, the map asks for every tile of the view a second time.
      if (borrowed) holdBaseMap(map.dropBaseMap(borrowed));
      restore();
    }
  }

  /* North, on a picture of a turned map: a needle turned the way the ground is turned, with an upright N at its
   * point. The whole thing is drawn here rather than loaded as an icon - it is a dozen lines of canvas, it has to
   * be turned by an angle, and a picture must never wait on a file that may not come.
   */
  function northArrow(ctx, x, y, size, bearing) {
    const r = size / 2, cx = x + r, cy = y + r;
    const a = -bearing * Math.PI / 180;      // the ground turns back by as much as the map turned
    const at = (ang, d) => ({ x: cx + Math.sin(ang) * d, y: cy - Math.cos(ang) * d });
    const tip = at(a, r * 0.78), tail = at(a + Math.PI, r * 0.78);
    const left = at(a + Math.PI / 2, r * 0.3), right = at(a - Math.PI / 2, r * 0.3);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.fillStyle = '#e4572e';               // the north half, in the app's own accent
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y); ctx.lineTo(left.x, left.y); ctx.lineTo(right.x, right.y); ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(230,235,242,.75)'; // and the south half, quieter
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y); ctx.lineTo(left.x, left.y); ctx.lineTo(right.x, right.y); ctx.closePath();
    ctx.fill();
    // the letter stays upright, wherever the needle points: a turned N is not a letter anyone reads
    const label = at(a, r * 1.05);
    ctx.font = `700 ${Math.round(size * 0.3)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(2, size * 0.09);
    ctx.strokeStyle = 'rgba(11,17,24,.75)';  // readable over any ground
    ctx.strokeText('N', label.x, label.y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('N', label.x, label.y);
    ctx.restore();
  }

  const fileName = ext => ((MB.state.projectName || 'map').replace(/[^\w\- ]+/g, '_').trim() || 'map') + '.' + ext;
  const toBlob = (canvas, type, q) => new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('The image could not be written'))), type, q));

  /* ---------- the dialog ---------- */
  MB.exportMap = {
    dlg: null, busy: false,

    // The resolutions this device will really draw: by the pixels of the whole picture, and by the largest picture
    // the graphics driver gives out - a backing store past that is refused, and the export would come out blank.
    maxScale() {
      const z = MB.map.getSize();
      const side = MB.map.maxFramePixels ? MB.map.maxFramePixels() : 4096;
      return [4, 3, 2, 1].find(s => z.x * z.y * s * s <= MAX_PIXELS && z.x * s <= side && z.y * s <= side) || 1;
    },

    build() {
      const dlg = this.dlg = document.createElement('div');
      dlg.id = 'exportDialog'; dlg.className = 'modal hidden';
      dlg.innerHTML = `<div class="modal-box export-box" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="exportTitle">
        <button type="button" class="modal-x" data-act="close" aria-label="Close" title="Close">✕</button>
        <h2 id="exportTitle">Export the map</h2>
        <p class="note">The map, its layers and the GenGIS logo, without the map's controls.</p>
        <div class="export-fields"></div>
        <div class="export-actions"><span class="export-status" role="status" aria-live="polite"></span><button type="button" class="btn with-icon" data-act="close">${MB.ICON.close}Cancel</button><button type="button" class="btn primary with-icon" data-act="export">${MB.ICON.download}Export</button></div>
      </div>`;
      document.body.appendChild(dlg);
      // ✕, Cancel, Esc and the backdrop close it. While exporting the first three call the export off, and the dialog
      // stays; the backdrop, which is easily hit by mistake, does nothing.
      dlg.addEventListener('click', e => { if (this.busy && e.target.closest('[data-act="close"]')) { e.stopImmediatePropagation(); this.cancel(); } });
      // (Kept from the dialog's own listener: by the time that one hears a real key the export is over, and it would close.)
      dlg.addEventListener('keydown', e => { if (this.busy && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.cancel(); } });
      MB.ui.wireDialog(dlg, { canClose: () => !this.busy });
      dlg.addEventListener('click', e => { if (!this.busy && e.target.closest('[data-act="export"]')) this.run(); });
    },

    open() {
      if (!this.dlg) this.build();
      const c = conf();
      if (c.scale > this.maxScale()) c.scale = this.maxScale();
      this.render();
      this.status('');
      MB.ui.openDialog(this.dlg);
    },

    render() {
      const c = conf(), box = this.dlg.querySelector('.export-fields'), size = MB.map.getSize(), max = this.maxScale();
      const seg = (label, key, opts) => `<div class="seg" role="radiogroup" aria-label="${esc(label)}">${opts.map(([v, t, dis]) => `<button type="button" role="radio" aria-checked="${c[key] === v}" data-k="${key}" data-v="${v}"${c[key] === v ? ' class="active"' : ''}${dis ? ' disabled' : ''}>${esc(t)}</button>`).join('')}</div>`;
      const pdf = c.format === 'pdf', jpeg = c.format !== 'png';
      box.innerHTML = `<div class="field"><span class="field-label">Format</span>${seg('Format', 'format', [['png', 'PNG image'], ['jpeg', 'JPEG image'], ['pdf', 'PDF']])}</div>
        <div class="field"><span class="field-label">Resolution</span>${seg('Resolution', 'scale', [1, 2, 3, 4].map(s => [s, s + '×', s > max]))}
          <p class="field-hint">${(size.x * c.scale).toLocaleString()} × ${(size.y * c.scale).toLocaleString()} px${max < 4 ? ' · larger is beyond what browsers can draw' : ''}</p></div>
        ${jpeg ? `<div class="field"><label class="field-label" for="exportQuality">Quality</label><div class="row"><input type="range" id="exportQuality" title="Quality" min="0.5" max="1" step="0.05" value="${c.quality}"><span class="val">${Math.round(c.quality * 100)}%</span></div>
          <p class="field-hint">Lower makes a smaller file.</p></div>` : ''}
        ${pdf ? `<div class="field"><label class="field-label" for="exportPaper">Paper</label><select id="exportPaper">${Object.keys(PAPERS).map(k => `<option value="${k}"${c.paper === k ? ' selected' : ''}>${PAPER_NAMES[k]}</option>`).join('')}</select></div>
          ${c.paper !== 'fit' ? `<div class="field"><span class="field-label">Orientation</span>${seg('Orientation', 'orient', [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']])}</div>` : ''}
          <div class="field"><span class="field-label">Margins</span>${seg('Margins', 'margin', [['none', 'None'], ['narrow', 'Narrow'], ['normal', 'Normal']])}</div>` : ''}
        <div class="field"><label class="check"><input type="checkbox" id="exportLogo"${c.logo ? ' checked' : ''}> GenGIS logo</label>
          <p class="field-hint">The base map's credits are always included: its providers require them.</p></div>`;
      box.querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => {
        const k = b.dataset.k; c[k] = k === 'scale' ? +b.dataset.v : b.dataset.v;
        MB.saveSettings(); this.render();
        const again = box.querySelector(`[data-k="${k}"][data-v="${b.dataset.v}"]`); if (again) again.focus();
      }));
      const q = box.querySelector('#exportQuality');
      if (q) q.addEventListener('input', () => { c.quality = +q.value; q.parentNode.querySelector('.val').textContent = Math.round(c.quality * 100) + '%'; MB.saveSettings(); });
      const p = box.querySelector('#exportPaper');
      if (p) p.addEventListener('change', () => { c.paper = p.value; MB.saveSettings(); this.render(); });
      box.querySelector('#exportLogo').addEventListener('change', e => { c.logo = e.target.checked; MB.saveSettings(); });
      MB.ui.radios(box); // arrow keys move along each choice, Tab steps over it
    },

    // `left`: how many are still to come. For the eye only: read aloud at every tile, nothing else would be heard.
    status(t, err, left) {
      const el = this.dlg.querySelector('.export-status'), html = esc(t || '') + (left > 0 ? `<span aria-hidden="true"> ${left.toLocaleString()} to go</span>` : '');
      if (el.innerHTML !== html) el.innerHTML = html;
      el.classList.toggle('err', !!err);
    },

    // The export that is running, called off: at once where it waits for something, else as soon as the map is drawn.
    cancel() {
      if (!this.stop || this.stop.canceled) return;
      this.stop.cancel();
      this.status('Canceling…');
      this.dlg.querySelectorAll('[data-act="close"]').forEach(x => { x.disabled = true; });
    },

    async run() {
      if (this.busy) return;
      const c = conf(), z = MB.map.getSize();
      if (!z.x || !z.y) { this.status('The map is not on screen: nothing to export.', true); return; }
      c.scale = Math.min(c.scale, this.maxScale());
      this.busy = true;
      const stop = this.stop = stopper();
      this.dlg.querySelectorAll('button, input, select').forEach(x => { x.dataset.wasDisabled = x.disabled ? '1' : ''; x.disabled = !x.matches('[data-act="close"]'); });
      this.dlg.querySelector('.modal-box').focus(); // (the button that had the keyboard is off: Esc and Tab are still the dialog's)
      try {
        const { canvas, blurry, bare, gaps, scale, size } = await render(c, (...a) => { if (!stop.canceled) this.status(...a); }, stop);
        this.status(c.format === 'pdf' ? 'Writing the PDF…' : 'Writing the image…');
        let blob;
        if (c.format === 'png') blob = await toBlob(canvas, 'image/png');
        else {
          const jpeg = await toBlob(canvas, 'image/jpeg', c.quality);
          if (c.format === 'jpeg') blob = jpeg;
          else {
            const lay = pageLayout(size.x, size.y, c);   // the map as it was when the picture was made
            blob = buildPdf(new Uint8Array(await jpeg.arrayBuffer()), canvas.width, canvas.height, lay.page, lay.box, MB.state.projectName || 'Map');
          }
        }
        stop.check();
        this.stop = null; // (handed over to be saved: too late to call off)
        this.dlg.querySelectorAll('[data-act="close"]').forEach(x => { x.disabled = true; });
        const out = fileName(c.format === 'jpeg' ? 'jpg' : c.format);
        if (!(await MB.download(out, blob))) { this.status(''); return; } // the app's share sheet: cancelled, or it failed (said there)
        this.status(`Saved: ${(blob.size / 1048576).toFixed(1)} MB` +
          (blurry ? ' · the sharper map tiles did not load: the map is at screen detail' : '') +
          (gaps ? ' · some of the map tiles did not load' : '') +
          (bare ? ' · some of the terrain did not load' : '') +
          (scale < c.scale - 0.01 ? ` · this device drew it at ${Math.round(scale * 10) / 10}×` : ''));
        MB.toast('Exported ' + out);
      } catch (e) {
        if (stop.canceled) { this.status('Canceled: nothing was saved.'); return; }
        console.error(e);
        this.status('Export failed: ' + (e && e.message ? e.message : e instanceof Event ? 'a picture on the map could not be read' : 'unknown error'), true); // (an image's error event)
      } finally {
        this.busy = false;
        this.stop = null;
        this.dlg.querySelectorAll('button, input, select').forEach(x => { x.disabled = x.dataset.wasDisabled === '1'; });
        if (!this.dlg.classList.contains('hidden')) this.dlg.querySelector('[data-act="export"]').focus(); // the keyboard back where it was
      }
    }
  };
  MB.exportMap.buildPdf = buildPdf; // for tests
  MB.exportMap.pageLayout = pageLayout;
  MB.exportMap.waits = WAITS;
})(window.MB);
