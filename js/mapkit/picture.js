/* GenGIS map kit - the pictures the engine draws the low panes' labels and icons with.
 *
 * The grids, the MGRS squares, the declination lines, the place names and the icons of a data layer or an imported
 * file all sit *under* the user's own objects (their panes are below overlayPane). Drawn as elements of the page
 * they would lie over everything the engine draws, however low their pane is: an element is over a canvas, and
 * that is the end of it. So they are drawn by the engine instead, each as one symbol in its pane's own source
 * (js/mapkit/draw.js), and this file is where the symbol's picture comes from.
 *
 * The picture is the browser's own drawing of the very element the page would have shown. The element is built by
 * the icon it was given, put in its own pane where the stylesheet reaches it, measured, and drawn to a canvas in
 * the font, the color, the letter spacing, the shadows and the dot the stylesheet asked for. css/app.css stays the
 * one place that says what a label looks like, and nothing of the five modules changes.
 *
 * What may be taken over, and nothing else: a marker that is not dragged and is no text box, whose icon is a
 * divIcon holding exactly one inline <svg> or one <span> of plain text, and which may carry a ::before
 * box that is a solid round dot with a blur-free ring (the city and capital dots). Anything else keeps its element
 * and is said out loud, once per class (js/mapkit/draw.js asks `takes` before it takes anything).
 *
 * Measuring is batched: every picture a frame asks for is built, appended, read in one go and taken away again, so
 * a pane of a thousand labels costs one layout and not a thousand. Identical labels - every airport of a kind,
 * every "SW" square - are one picture, kept by a key made of everything that can change how it looks.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit;

  // How many device pixels one CSS pixel of a picture is drawn with. Text drawn at 1 and then sampled at a
  // fractional position reads soft, so the floor is 2 whatever the screen is; beyond 3 the atlas costs more than
  // the sharpness is worth (js/mapkit/draw.js draws its fill patterns by the same rule).
  const MIN_SCALE = 2, MAX_SCALE = 3;
  // How many pictures nothing is using are kept before the oldest are given back to the engine.
  const IDLE_KEEP = 512;
  // A pane of more distinct pictures than this is worth saying out loud: each is a place in the engine's atlas.
  const WARN_AT = 1500;

  const scaleNow = () => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.ceil(window.devicePixelRatio || 1)));

  /* ---------------------------------------------------------------- the grammar */

  // One inline <svg>...</svg>, or one <span> holding text and no markup.
  const SIMPLE = /^\s*(?:<svg\b[\s\S]*<\/svg>|<span(?:\s[^<>]*)?>[^<>]*<\/span>)\s*$/i;

  const said = new Set();
  function refuse(marker, why) {
    const cls = (marker.options.icon && marker.options.icon.options.className) || '(no class)';
    if (said.has(cls)) return false;
    said.add(cls);
    console.warn('The map draws "' + cls + '" as an element of the page, not inside the map: ' + why);
    return false;
  }

  // Whether this marker can be one picture. Said once per class when it cannot.
  function takes(marker) {
    const o = marker && marker.options;
    if (!o) return false;
    if (o.draggable) return refuse(marker, 'it can be dragged');
    if (o.textMarker) return refuse(marker, 'it is a text box');
    const icon = o.icon;
    if (!icon || !(icon instanceof kit.DivIcon)) return refuse(marker, 'its icon is not a divIcon');
    const html = icon.options.html;
    if (typeof html !== 'string' || !html.trim()) return refuse(marker, 'it has no markup of its own');
    if (!SIMPLE.test(html)) return refuse(marker, 'its markup is more than one <svg> or one <span> of text');
    return true;
  }

  /* ---------------------------------------------------------------- reading what the stylesheet said
   * Three small parsers, each a pure function over a computed style, so they can be read and tested on their own
   * (tests/mapkitpicture.test.js). */

  // "rgba(0,0,0,.9) 0 0 2px, #000 0 1px 2px" -> [{ x, y, blur, color }], in the order they are painted (the first
  // one in the list is drawn on top, so they are drawn back to front).
  function shadows(text) {
    const out = [];
    for (const part of splitTop(text)) {
      const color = colorOf(part);
      const nums = part.replace(COLOR_RE, ' ').match(/-?[\d.]+px/g);
      if (!nums || nums.length < 2) continue;
      out.push({ x: parseFloat(nums[0]), y: parseFloat(nums[1]), blur: nums[2] ? parseFloat(nums[2]) : 0, color });
    }
    return out.reverse();
  }

  // "drop-shadow(rgba(0,0,0,.5) 0px 1px 1px) drop-shadow(...)" -> the same shape. Anything that is not a
  // drop-shadow is not understood, and the caller is told so by an empty answer.
  function filterShadows(filter) {
    const f = String(filter || '');
    if (!f || f === 'none') return [];
    const re = /drop-shadow\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi;
    const out = [];
    let m;
    while ((m = re.exec(f))) { const one = shadows(m[1]); if (one.length) out.push(one[0]); }
    // Anything else in a filter - a blur, a grayscale - is not something this can draw: the caller is told so by
    // an empty answer and leaves the marker its element.
    if (f.replace(re, '').trim()) return [];
    return out;
  }

  // The ring around a dot: "rgba(0,0,0,.75) 0px 0px 0px 1.5px". Only a ring - no blur, no offset - is understood.
  function ring(boxShadow) {
    const list = splitTop(boxShadow);
    for (const part of list) {
      const color = colorOf(part);
      const nums = part.replace(COLOR_RE, ' ').match(/-?[\d.]+px/g);
      if (!nums || nums.length < 4) continue;
      const [x, y, blur, spread] = nums.map(parseFloat);
      if (x || y || blur || !(spread > 0)) continue;
      return { spread, color };
    }
    return null;
  }

  const COLOR_RE = /(?:rgba?\([^)]*\)|#[0-9a-f]{3,8}|\b[a-z]{3,20}\b(?!\())/i;
  const colorOf = part => { const m = part.match(COLOR_RE); return m && m[0] !== 'px' ? m[0] : '#000'; };
  // Split on the commas that are not inside brackets (a color is rgba(0, 0, 0, .5)).
  function splitTop(text) {
    const out = [];
    let depth = 0, from = 0;
    const s = String(text || '');
    if (!s || s === 'none') return out;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && !depth) { out.push(s.slice(from, i)); from = i + 1; }
    }
    out.push(s.slice(from));
    return out.map(p => p.trim()).filter(Boolean);
  }

  /* ---------------------------------------------------------------- the key
   * Everything that can change how a label looks, and nothing else: two airports of a kind, or two squares named
   * "SW", are one picture. */
  function keyOf(marker) {
    const io = marker.options.icon.options;
    const size = io.iconSize ? [].concat(io.iconSize).join('x') : '-';
    const anchor = io.iconAnchor ? [].concat(io.iconAnchor).join('x') : '-';
    return [io.className || '', marker._extraClass || '', io.html, size, anchor, scaleNow()].join('\u0000');
  }

  /* ---------------------------------------------------------------- what is drawn, and where */

  const byKey = new Map();      // key -> record
  const usedBy = new Map();     // which records each pane is drawing with now (pane key -> Set of record keys)
  let nextId = 0;
  let pending = [];             // what this frame has asked for
  let frame = 0;
  let warned = false;
  let era = 0;                  // bumped when every picture is thrown away (restyle): older jobs are dropped
  let tried = 0, idleAtSweep = 0;   // what a test reads to see that the shop is not spinning (stats)

  /* A picture for this marker: its record when it is ready, null while it is being made (the pane is drawn again
   * when it arrives) - and null where none can be made, with the marker handed to the page. `onReady` is called once
   * for each pane that waits for the picture, whichever of them asked for it first.
   *
   * A record that is neither ready nor queued is a hole: the marker that asked for it may have left the map before
   * the batch ran, and every later marker of the same label would find the empty record and wait for a picture
   * nobody is making. So a record only ever sits in the table while it is ready, queued, or known to be
   * undrawable - and an undrawable one is tried a second time and then let be, rather than queued afresh sixty
   * times a second. */
  function need(marker, paneName, onReady) {
    const key = keyOf(marker);
    const have = byKey.get(key);
    if (have) {
      have.used = true;
      if (have.id) return have;
      if (have.failed) { marker._drawAsElement(); return null; }   // it cannot be drawn: the page shows it instead
      queue(have, marker, paneName, onReady);
      return null;
    }
    const rec = { key, id: null, used: true, idleAt: 0, tries: 0, queued: false, failed: false, waiting: new Map() };
    byKey.set(key, rec);
    queue(rec, marker, paneName, onReady);
    return null;
  }

  function queue(rec, marker, paneName, onReady) {
    rec.waiting.set(paneName + '\u0000' + kit.stamp(marker._map), onReady);
    if (rec.queued) return;
    rec.queued = true;
    pending.push({ marker, rec, era });
    if (!frame) frame = window.requestAnimationFrame ? window.requestAnimationFrame(measureBatch) : setTimeout(measureBatch, 0);
  }

  // How many times a label that could not be drawn is tried before the kit stops trying (the second attempt is for
  // a label whose stylesheet or font had not arrived the first time).
  const MAX_TRIES = 2;

  /* Everything this frame asked for, measured in one go: the elements are built and appended first, then read
   * (one layout for all of them) and taken away again, and only then drawn - so the page is touched once and
   * nothing of it is read after a picture starts being painted. */
  async function measureBatch() {
    frame = 0;
    const batch = pending;
    pending = [];
    if (!batch.length) return;

    const built = [];
    for (const job of batch) {
      const marker = job.marker, map = marker._map;
      // The marker went before its picture was made, or everything was thrown away while this batch waited: the
      // record is given up, so the next marker that wants this label asks for it afresh.
      if (job.era !== era || job.rec.id) continue;
      if (!map) { forget(job.rec); continue; }
      const pane = map.getPane(marker.options.pane) || map.getPane('overlayPane');
      if (!pane) { forget(job.rec); continue; }
      const el = marker.options.icon.createIcon();
      if (marker._extraClass) el.classList.add(marker._extraClass);
      el.style.visibility = 'hidden';
      el.style.transform = map._htmlCorner(pane); // on whole pixels, wherever a pan has taken the pane
      pane.appendChild(el);
      built.push({ job, el, map });
    }
    if (!built.length) return;

    for (const b of built) {
      try { b.shot = read(b.el, b.job.marker); } catch (e) { b.shot = null; }
      kit.DomUtil.remove(b.el);
    }
    // a drawing has to be decoded before it can be painted
    await Promise.all(built.map(b => (b.shot && b.shot.svg) ? decode(b.shot) : null).filter(Boolean));

    const waiting = new Map();
    for (const b of built) {
      const job = b.job;
      // Everything was thrown away while the drawings were being decoded: this one is of a size nobody wants now,
      // and handed to the engine it would stay there for good.
      if (job.era !== era) continue;
      job.rec.queued = false;   // (and not a moment earlier: a pane planned in the meantime must not ask for it twice)
      try {
        const made = b.shot && paint(b.shot);
        if (made) {
          job.rec.id = 'mb-pic-' + (++nextId);
          job.rec.offset = made.offset;
          job.rec.box = made.box;
          job.rec.width = made.width;
          job.rec.height = made.height;
          job.rec.pixelRatio = made.pixelRatio;
          job.rec.tries = 0;
          addToEngine(b.map, job.rec, made.pixels);
        } else cannotDraw(job.rec, null);     // nothing to draw it from
      } catch (e) {
        cannotDraw(job.rec, e);
      }
      job.rec.waiting.forEach((tell, pane) => waiting.set(pane, tell));
      job.rec.waiting.clear();
    }
    waiting.forEach(tell => tell());
    if (!warned && byKey.size > WARN_AT) {
      warned = true;
      console.warn('The map is holding more than ' + WARN_AT + ' different labels: each one is a place in the engine\'s own atlas.');
    }
    sweep();
  }

  // A record nobody is making a picture for any more: out of the table, so the next marker that wants this label
  // asks for it afresh - and so do the panes that were waiting for it.
  function forget(rec) { byKey.delete(rec.key); rec.waiting.forEach(tell => tell()); }

  /* A label that could not be drawn. The record is kept with its count, so the next marker that wants this label
   * tries once more (a stylesheet or a font may only have arrived since) and then no more: it is marked as one
   * that cannot be drawn, every marker that asks for it is given its element (need), and the kit stops building,
   * reading and throwing away an element for it on every frame. Said once per label.
   *
   * The count has to live on the record. Letting the record go after a failure would start the count afresh every
   * time, which is the same endless trying by another route. */
  function cannotDraw(rec, e) {
    rec.tries++;
    tried++;
    if (rec.tries < MAX_TRIES) return;
    rec.failed = true;
    console.warn('A label could not be drawn inside the map; it is drawn as an element of the page instead', e || '');
  }

  // The one drawing a label holds, decoded so that it can be painted.
  function decode(shot) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => { shot.svg.img = img; resolve(); };
      img.onerror = () => { shot.svg = null; resolve(); };
      img.src = shot.svg.url;
    });
  }

  /* One element, read: where it sits against the marker's place, what its one child is, and everything the
   * stylesheet says about how that child is drawn. Nothing is painted here. */
  function read(el, marker) {
    const scale = scaleNow();
    const io = marker.options.icon.options;
    const b = el.getBoundingClientRect();
    // Where the marker's place is inside that box: the icon's anchor, or the box's own corner when it sizes itself.
    const anchor = io.iconAnchor ? kit.point(io.iconAnchor) : (io.iconSize ? kit.point(io.iconSize).divideBy(2) : kit.point(0, 0));
    const place = { x: b.left + anchor.x, y: b.top + anchor.y };

    const child = el.firstElementChild;
    if (!child) return null;
    const tag = child.tagName.toLowerCase();
    const cs = window.getComputedStyle(child);
    const r = child.getBoundingClientRect();
    const shot = {
      scale, place,
      dot: dotOf(el, place),
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      box: { left: b.left, top: b.top, width: b.width, height: b.height }
    };

    if (tag === 'span') {
      const text = child.textContent;
      if (!text) return null;
      shot.text = {
        text,
        font: cs.font && cs.font !== '' ? cs.font : [cs.fontStyle, cs.fontWeight, cs.fontSize, cs.fontFamily].join(' '),
        letterSpacing: cs.letterSpacing,
        size: parseFloat(cs.fontSize) || 11,
        color: cs.color,
        list: shadows(cs.textShadow)
      };
    } else if (tag === 'svg') {
      if (!(r.width > 0) || !(r.height > 0)) return null;
      const clone = child.cloneNode(true);
      clone.setAttribute('width', String(r.width));
      clone.setAttribute('height', String(r.height));
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.style.color = cs.color; // so a currentColor in the drawing comes out as the stylesheet meant it
      // the drawing may be scaled by the stylesheet (the one a click picked out is drawn larger)
      const scaleOf = /matrix\(\s*([\d.]+)/.exec(cs.transform || '');
      shot.svg = {
        url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone)),
        list: filterShadows(cs.filter),
        grow: scaleOf ? parseFloat(scaleOf[1]) : 1,
        img: null
      };
    } else return null;
    return shot;
  }

  /* What was read, drawn: the ink and every shadow around it, in a canvas no larger than it has to be. */
  function paint(shot) {
    const list = (shot.text && shot.text.list) || (shot.svg && shot.svg.list) || [];
    let pad = 0;
    for (const s of list) pad = Math.max(pad, Math.abs(s.x) + s.blur, Math.abs(s.y) + s.blur);
    const r = drawnRect(shot);
    let minX = r.left - pad, minY = r.top - pad, maxX = r.right + pad, maxY = r.bottom + pad;
    if (shot.dot) {
      minX = Math.min(minX, shot.dot.left); minY = Math.min(minY, shot.dot.top);
      maxX = Math.max(maxX, shot.dot.right); maxY = Math.max(maxY, shot.dot.bottom);
    }
    const w = Math.ceil(maxX - minX), h = Math.ceil(maxY - minY);
    if (!(w > 0) || !(h > 0) || w * h > 1024 * 1024) return null;
    if (shot.svg && !shot.svg.img) return null;

    const scale = shot.scale;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.translate(-minX, -minY);
    // How far to the left a shadow pass puts the ink itself, which is well outside the canvas (see paintText).
    const far = (maxX - minX) + Math.max(r.width, shot.dot ? shot.dot.right - shot.dot.left : 0) + 64;
    if (shot.dot) paintDot(ctx, shot.dot);
    if (shot.text) paintText(ctx, shot, scale, far);
    else paintSvg(ctx, shot, scale, r, far);

    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const place = shot.place;
    return {
      width: canvas.width, height: canvas.height, pixelRatio: scale, pixels,
      offset: [Math.round(minX - place.x), Math.round(minY - place.y)],
      // What a pointer is tested against: the element's own box against the marker's place - or, where the
      // stylesheet gave the element no box at all and let what is in it hang out (a label), what was drawn.
      box: shot.box.width > 0 && shot.box.height > 0
        ? [Math.round(shot.box.left - place.x), Math.round(shot.box.top - place.y), Math.round(shot.box.width), Math.round(shot.box.height)]
        : [Math.round(minX - place.x), Math.round(minY - place.y), w, h]
    };
  }

  // Where the child is really drawn: its own box, grown about its middle where the stylesheet scales it.
  function drawnRect(shot) {
    const r = shot.rect, grow = (shot.svg && shot.svg.grow) || 1;
    if (grow === 1) return r;
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const w = r.width * grow / 2, h = r.height * grow / 2;
    return { left: cx - w, top: cy - h, right: cx + w, bottom: cy + h, width: r.width * grow, height: r.height * grow };
  }

  // The round dot some labels carry (the city and capital marks), if the stylesheet draws one.
  function dotOf(el, place) {
    let cs;
    try { cs = window.getComputedStyle(el, '::before'); } catch (e) { return null; }
    if (!cs || !cs.content || cs.content === 'none') return null;
    const w = parseFloat(cs.width), h = parseFloat(cs.height);
    if (!(w > 0) || !(h > 0)) return null;
    const left = place.x + parseFloat(cs.left || 0), top = place.y + parseFloat(cs.top || 0);
    const r = ring(cs.boxShadow);
    const pad = r ? r.spread : 0;
    return {
      left: left - pad, top: top - pad, right: left + w + pad, bottom: top + h + pad,
      x: left, y: top, w, h, radius: parseFloat(cs.borderTopLeftRadius) || 0,
      background: cs.backgroundColor, ring: r
    };
  }

  function paintDot(ctx, dot) {
    const round = (x, y, w, h, r) => {
      ctx.beginPath();
      const rr = Math.min(r, w / 2, h / 2);
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    };
    if (dot.ring) {
      ctx.fillStyle = dot.ring.color;
      round(dot.x - dot.ring.spread, dot.y - dot.ring.spread, dot.w + dot.ring.spread * 2, dot.h + dot.ring.spread * 2, dot.radius + dot.ring.spread);
      ctx.fill();
    }
    ctx.fillStyle = dot.background;
    round(dot.x, dot.y, dot.w, dot.h, dot.radius);
    ctx.fill();
  }

  /* Text, in the font the stylesheet gives it: its shadows first, back to front, then the text once.
   *
   * A canvas draws the ink and its shadow together, so a pass per shadow would also lay the ink down once per
   * shadow and anything half-transparent in it would come out too solid. Each shadow pass therefore puts the ink
   * itself far off the left of the canvas and pushes the shadow back by the same distance: what lands on the
   * canvas is the shadow alone. The ink is then drawn once, with no shadow at all.
   *
   * A canvas shadow is in device pixels whatever the transform says, so its offset and blur are scaled by hand. */
  function paintText(ctx, shot, scale, far) {
    const t = shot.text;
    ctx.save();
    ctx.font = t.font;
    if ('letterSpacing' in ctx && t.letterSpacing && t.letterSpacing !== 'normal') ctx.letterSpacing = t.letterSpacing;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(t.text);
    const ascent = m.fontBoundingBoxAscent || m.actualBoundingBoxAscent || t.size * 0.8;
    const descent = m.fontBoundingBoxDescent || m.actualBoundingBoxDescent || t.size * 0.2;
    const left = shot.rect.left + spare(shot.rect.width, m.width);
    const base = shot.rect.top + (shot.rect.height - (ascent + descent)) / 2 + ascent;
    ctx.fillStyle = t.color;
    for (const s of t.list) {
      ctx.save();
      ctx.shadowColor = s.color;
      ctx.shadowOffsetX = (s.x + far) * scale;
      ctx.shadowOffsetY = s.y * scale;
      ctx.shadowBlur = s.blur * scale;
      ctx.fillText(t.text, left - far, base);
      ctx.restore();
    }
    ctx.fillText(t.text, left, base);
    ctx.restore();
  }
  // Canvas measures a run of text a hair differently from layout; the difference is shared out either side.
  const spare = (laid, drawn) => (laid > drawn ? (laid - drawn) / 2 : 0);

  // A drawing, as the page would show it: the very markup, decoded as a picture. Its shadows are drawn the same
  // way as the text's - the drawing itself off the canvas, the shadow pushed back onto it - so a half-transparent
  // part of the drawing is laid down once and comes out as see-through as the page shows it.
  function paintSvg(ctx, shot, scale, r, far) {
    const img = shot.svg.img;
    for (const s of shot.svg.list) {
      ctx.save();
      ctx.shadowColor = s.color;
      ctx.shadowOffsetX = (s.x + far) * scale;
      ctx.shadowOffsetY = s.y * scale;
      ctx.shadowBlur = s.blur * scale;
      ctx.drawImage(img, r.left - far, r.top, r.width, r.height);
      ctx.restore();
    }
    ctx.drawImage(img, r.left, r.top, r.width, r.height);
  }

  /* ---------------------------------------------------------------- the engine's copy of them */

  // The picture handed to the engine, and let go of here: the engine holds it from now on.
  function addToEngine(map, rec, pixels) {
    const gl = map.engine && map.engine();
    rec.map = map;
    if (!gl || !gl.addImage) return;
    map.whenStyleReady(() => {
      if (gl.hasImage(rec.id)) return;
      gl.addImage(rec.id, { width: rec.width, height: rec.height, data: new Uint8Array(pixels.data) }, { pixelRatio: rec.pixelRatio });
    });
  }
  function takeFromEngine(rec) {
    const map = rec.map, gl = map && map.engine && map.engine();
    if (gl && rec.id) map.whenStyleReady(() => { if (gl.hasImage(rec.id)) gl.removeImage(rec.id); });
  }

  // Pictures nothing has asked for in a while are given back, oldest first - never in the frame they went unused,
  // because a tile still being built may yet ask for one.
  function sweep() {
    // What is being drawn with right now: every pane says which labels it is drawing with each time it is planned
    // (inUse below), and a pane that is not planned between two batches goes on drawing with what it had. Asking
    // the records themselves instead - "was this one asked for since the last sweep" - would call a pane's labels
    // idle the moment the pane rested, and give away pictures that are on the screen.
    const live = new Set();
    usedBy.forEach(keys => keys.forEach(k => live.add(k)));
    const idle = [];
    byKey.forEach(rec => {
      const used = rec.used || live.has(rec.key);
      if (!used && rec.id) idle.push(rec);
      else if (used) { rec.used = false; rec.idleAt = 0; }
    });
    const now = Date.now();
    idleAtSweep = idle.length;
    for (const rec of idle) if (!rec.idleAt) rec.idleAt = now;
    if (idle.length <= IDLE_KEEP) return;
    idle.sort((a, b) => a.idleAt - b.idleAt);
    for (const rec of idle.slice(0, idle.length - IDLE_KEEP)) {
      if (rec.idleAt === now) continue; // it only fell idle in this pass
      takeFromEngine(rec);
      byKey.delete(rec.key);
    }
  }

  /* Which labels a pane is drawing with now, told by whoever planned it (js/mapkit/draw.js). This is what keeps a
   * picture while the pane that shows it rests, and lets it go once the pane stops drawing it. */
  function inUse(paneKey, keys) {
    if (keys && keys.size) usedBy.set(paneKey, keys);
    else usedBy.delete(paneKey);
  }

  // Everything measured again: the screen's pixel density changed (a window moved to another monitor), or the
  // stylesheet did. Whoever draws them is told to draw them again.
  function restyle() {
    byKey.forEach(takeFromEngine);
    byKey.clear();
    usedBy.clear();
    pending = [];       // what a frame had asked for is about to be asked for again, at the new size
    era++;              // and what is still in flight from before belongs to nothing now
    said.clear();
    warned = false;
  }

  // A screen of another density: everything is drawn again at the new one.
  if (window.matchMedia) {
    let watch = null;
    const listen = () => {
      if (watch && watch.removeEventListener) watch.removeEventListener('change', onChange);
      watch = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
      if (watch.addEventListener) watch.addEventListener('change', onChange);
    };
    const onChange = () => { restyle(); listen(); if (MB.map && MB.map.drawing) MB.map.drawing().touchAll(); };
    listen();
  }

  // The picture a marker is drawn with now, if it has one (js/mapkit/draw.js answers a test with it).
  function recordOfMarker(marker) {
    const rec = byKey.get(keyOf(marker));
    return rec && rec.id ? rec : null;
  }

  kit.pictures = {
    takes, keyOf, need, inUse, recordOfMarker, restyle,
    parse: { shadows, filterShadows, ring, splitTop },
    count: () => byKey.size,
    // What the shop is holding and how hard it is working: a test reads this to see that a label nobody can draw
    // is let be after a try or two, and that a picture a resting pane is drawing with is not called idle.
    stats: () => ({ kept: byKey.size, tried, failed: Array.from(byKey.values()).filter(r => r.failed).length, idle: idleAtSweep }),
    MIN_SCALE, MAX_SCALE, IDLE_KEEP, WARN_AT
  };
})(window.MB);
