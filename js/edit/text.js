/* GenGIS - writing in a text: the keyboard going into the box and out of it again, the words reaching the project,
 * and the box keeping the size of what it holds.
 *
 * The box itself belongs to the map (js/mapkit/html.js draws a text as a marker whose element holds a textarea, and
 * sizes it); what is here is everything about writing in one:
 *
 *   - enable() opens it for writing, disable() closes it again. Only the object the Select tool has picked is open
 *     (js/edit/handles.js), so a press anywhere else is a press on the map, as it always was.
 *   - the box says what happens to it in the three events the app listens for: textchange while it is written
 *     in, textfocus and textblur as the keyboard arrives and leaves. js/features.js decides what each means
 *     for the project - a draft that holds nothing leaves no trace, words typed are one undo step, a text emptied
 *     on purpose is removed and says so.
 *   - while it is open the press in it is the caret's: the map neither pans nor draws from it, a click in it is not
 *     a click on the map (it picks the text, if that is not picked already), and a double-click picks a word instead of zooming. While it is closed the press goes on
 *     to the map, which is what picks the object.
 *
 * The box is sized to its words on every keystroke, and the words sit around the text's own point whatever that
 * size is (js/features.js anchors it), so the text stays on its place while it is written in - on a map that is
 * turned or tilted as well, where the place is asked of the engine and the box itself stays upright.
 *
 * How a box is opened, closed and given the keyboard is after Leaflet-Geoman 2.20.2 (MIT: js/mapkit/LICENSE-geoman).
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const edit = MB.edit = MB.edit || {};
  const boxOf = marker => (marker && marker.textBox && marker.textBox.area) || null;
  const focused = ta => !!(ta && typeof document !== 'undefined' && document.activeElement === ta);

  // Where in the words a point on the page is, as a place in the box's text: the browser's own answer, which inside
  // a box is an offset in what it holds. Null when the browser will not say (then the caret goes where it was last) -
  // and when it names something else than the box: some answer with the element around it and offset 0, which would
  // otherwise read as the start of the words.
  function caretAt(ta, e) {
    const doc = ta.ownerDocument || document;
    const inBox = node => !!node && (node === ta || ta.contains(node));
    let at = null;
    try {
      if (doc.caretPositionFromPoint) {
        const p = doc.caretPositionFromPoint(e.clientX, e.clientY);
        if (p && inBox(p.offsetNode)) at = p.offset;
      } else if (doc.caretRangeFromPoint) {
        const r = doc.caretRangeFromPoint(e.clientX, e.clientY);
        if (r && inBox(r.startContainer)) at = r.startOffset;
      }
    } catch (err) { at = null; }
    return typeof at === 'number' ? Math.max(0, Math.min(at, ta.value.length)) : null;
  }

  /* The caret into the box, at the place it was clicked.
   *
   * A press in a box that is only being read is the object's: the browser is not allowed to put the caret in from it
   * (js/mapkit/html.js prevents it), because a press that turns into a pan or a turn of the map would drag a
   * selection through the words. So the caret goes in at the release instead - by then the press is known to have
   * been a plain click and not a drag - and it goes in where the words were clicked, which is where the browser
   * would have put it. A click under Select picks the text, which opens its box and leaves the keyboard alone; the
   * box is given it here, at the place clicked, so writing starts there in one go.
   * A box the press found open is the browser's own: it put the caret in, and nothing here moves it. */
  function caretFromClick(marker, e) {
    const ta = boxOf(marker);
    if (!ta) return;
    // Only a plain, single click of the first button: another button, a key held to add the text to the selection or
    // to turn the map, and the second click of a double-click (which picks a word) leave the caret alone. (The press
    // rule of MB.edit.canStart cannot be asked here: a click is not a press, and the browser says as much - it comes
    // with no pointer of its own.)
    if (e.button || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.detail > 1) return;
    if (MB.map && MB.map.dragging && MB.map.dragging.moved()) return; // the click a drag of the map leaves behind
    const at = caretAt(ta, e);
    ta.focus({ preventScroll: true });
    if (at != null) { try { ta.setSelectionRange(at, at); } catch (err) { /* a box with nothing to place it in */ } }
  }

  // Opened for writing: the caret may go in, the words may change, and the presses in it are the box's own.
  function enable(marker) {
    const ta = boxOf(marker);
    if (!ta) return marker.textBox;
    marker._mbTextOn = true;
    ta.readOnly = false;
    ta.classList.add('mb-text-open');
    ta.style.userSelect = '';
    // A click in the box of the picked text is the caret's and goes no further (js/mapkit/html.js reads this). Open
    // but not picked - a text just placed with the Text tool, once that tool has handed over to Select - the click is
    // still what picks it, so it is let through to the object (which keeps it from the map, as it does any click).
    ta._mbDisableClick = MB.selected === marker;
    // The keyboard stays where it is. A text is picked in many ways - the Layers list, a search, the attribute table,
    // Ctrl+D, a layer unlocked - and with the caret in its words Backspace would take a letter and not the object,
    // and the letter that arms a tool would be written into the text. Who means to write says so: a click in the
    // words (caretFromClick), the Text tool and "Edit text" (textBox.focus).
    // A box that has the keyboard already - a text put back into edit mode while the caret is in it, which is what
    // clicking inside a box just written in does - says so here: nothing else would, and the app would never hear
    // that the box was left.
    if (focused(ta)) marker.fire('textfocus');
    return marker.textBox;
  }

  // Closed again: the keyboard goes first, so that what the box says is still its words when the app is told it was
  // left (js/features.js decides there whether a text was emptied on purpose).
  function disable(marker) {
    const ta = boxOf(marker);
    if (!ta) return marker.textBox;
    marker._mbTextOn = false;
    if (focused(ta)) ta.blur();
    ta.readOnly = true;
    ta.classList.remove('mb-text-open');
    ta.style.userSelect = 'none';
    ta._mbDisableClick = false;
    return marker.textBox;
  }

  // The caret into the box. It throws when the text is not open for writing, which is what every caller is written
  // around: they select the text first and let the throw by if that did not open it (a locked object, a hidden one).
  function focus(marker) {
    const ta = boxOf(marker);
    if (!ta || !marker._mbTextOn) throw new Error('The text is not open for writing');
    ta.focus({ preventScroll: true });
    return marker.textBox;
  }

  /* The box being written in stays in sight when the map gets smaller: a phone's keyboard takes the lower half of the
   * page, and the map keeps its center, which would leave a text from its upper part above the edge and one from its
   * lower part behind the keyboard. The map is moved by what is missing, clear of the tool's hint and the credits.
   * What is missing is measured on the ground, not in pixels: on a tilted map a place near the camera moves many times
   * as far as the middle does. (Again if need be: on standing ground the camera's height changes with the place.) */
  const EDGE = 8; // px of air around the box
  let watched = null, frame = 0;
  // The box being written in, or null.
  const writing = () => {
    const ta = typeof document !== 'undefined' && document.activeElement;
    return ta && ta._mbWired && !ta.readOnly ? ta : null;
  };
  const linesIn = words => words.split('\n').length;
  // The line the caret is in, on the page: its middle from the middle of the box, how far it reaches up and down from
  // there, and whether it stands more than it lies. (The lines of a turned text are turned with it.)
  const lineOf = ta => {
    const t = new DOMMatrix(getComputedStyle(ta).transform), all = ta.offsetHeight, high = all / linesIn(ta.value);
    const off = (linesIn(ta.value.slice(0, ta.selectionEnd)) - 0.5) * high - all / 2;
    return { x: t.c * off, y: t.d * off, half: (Math.abs(t.d) * high + Math.abs(t.b) * ta.offsetWidth) / 2, stands: Math.abs(t.b) > Math.abs(t.d) };
  };
  function keepInSight() {
    const ta = writing(), m = MB.map;
    if (!ta) return;
    const ll = ta._mbText.getLatLng(), box = ta.getBoundingClientRect(), map = m.getContainer().getBoundingClientRect();
    const edge = (el, side) => { const r = el && el.getBoundingClientRect(); return r && r.height ? r[side] - map.top : null; }; // (no height while it is hidden)
    const hint = edge(document.getElementById('toolHint'), 'bottom');
    const feet = Array.from(m.getContainer().querySelectorAll('.mb-bottom'), el => edge(el, 'top')).filter(y => y !== null);
    const top = (hint || 0) + EDGE, bottom = Math.min(map.height, ...feet) - EDGE;
    // How far up a tall box goes, out at the top: not at all while the line being written is on the map, else until that
    // line is clear of the credits (where not even a line has room between them and the hint, just on the map).
    const line = lineOf(ta), down = box.height / 2 + line.y + line.half, foot = map.height - EDGE;
    if (line.stands && box.height > bottom - top) return; // (which end of such a line is written at is not known here)
    const lift = top + down <= foot ? 0 : top + down - (bottom - top >= 2 * line.half ? bottom : foot);
    // the box around its own point, and where the point may stand so that all of the box shows, or that much of it
    const at = m.toScreen(ll), left = at.x - (box.left - map.left), up = at.y - (box.top - map.top);
    const within = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const world = p => m.project(p);
    const highest = top + up - lift, lowest = Math.max(highest, bottom - (box.height - up));
    for (let i = 0; i < 4; i++) {
      const p = m.toScreen(ll);
      const to = { x: within(p.x, EDGE + left, map.width - EDGE - (box.width - left)), y: within(p.y, highest, lowest) };
      // (a place behind the camera has a pixel too, but the ground there is another: the text is brought to the lower edge)
      if (world(m.fromLevel(p, ll)).distanceTo(world(ll)) > map.width) { to.x = map.width / 2; to.y = lowest; }
      if (Math.abs(to.x - p.x) < 1 && Math.abs(to.y - p.y) < 1) return;
      const by = world(ll).subtract(world(m.fromLevel(to, ll)));
      m.setView(m.unproject(world(m.getCenter()).add(by)));
    }
  }
  // Whether the line being written is on a map of that size. Asked while the resize is told, the box still stands
  // where it was last seen: it is put on its new place with the next picture.
  function inView(size) {
    const ta = writing();
    if (!ta) return false;
    const box = ta.getBoundingClientRect(), map = MB.map.getContainer().getBoundingClientRect(), line = lineOf(ta);
    const x = box.left - map.left + box.width / 2 + line.x, y = box.top - map.top + box.height / 2 + line.y;
    return x >= 0 && y >= 0 && x <= size.x && y <= size.y;
  }
  // Only a map that got smaller is moved, and only for a text that was in view: one the user has moved the map away
  // from stays where it is. A keyboard slides in over several sizes: what one of them has begun, the next puts off.
  function watchSize() {
    if (watched === MB.map || !MB.map || !MB.map.on) return;
    watched = MB.map;
    let was = watched.getSize();
    watched.on('resize', () => {
      const old = was, now = was = watched.getSize();
      if (!frame && !((now.x < old.x || now.y < old.y) && inView(old))) return;
      cancelAnimationFrame(frame); // two frames on, when the boxes have been put on their new places
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => { frame = 0; }); // (moved, they stand at the old ones for one frame more)
        keepInSight();
      }); });
    });
  }

  // Everything the box tells the app, and everything it keeps to itself. Set up once per box: the map gives a text
  // that was hidden and shown again the same box back (js/mapkit/html.js), so the listeners are still on it.
  function wire(marker) {
    const ta = boxOf(marker);
    if (!ta || ta._mbWired) return;
    ta._mbWired = true;
    ta._mbText = marker; // whose words these are: the box the keyboard is in answers for itself (js/features.js, leaveText)

    ta.addEventListener('input', () => {
      const text = ta.value;
      // sized to what it holds now, by the map's own sizing (setText writes the value and sizes the box)
      try { marker.textBox.setText(text); } catch (err) { /* no box of its own yet */ }
      marker.fire('textchange', { text });
    });
    ta.addEventListener('focus', () => { watchSize(); marker.fire('textfocus'); });
    ta.addEventListener('blur', () => {
      marker.fire('textblur');
      // The keyboard has left a box nobody has picked: it is a plain box again. A text placed with the Text tool is
      // written in without being selected (js/edit/draw.js asks its box for the keyboard as it places it), so
      // without this nothing would ever close that one - and an open box takes every press that lands in it, so the
      // next click on the same spot would go to it instead of placing the next text. A box whose text is the one
      // picked stays open, so clicking back into it is writing in it again.
      // Switching to another window is no such leaving: the box is still what the page's keyboard is in, and the
      // browser gives it back with the window. Closed, the next letter typed would pick a tool instead.
      if (MB.selected !== marker && !focused(ta)) disable(marker);
    });

    // While the box is open, the press in it belongs to the caret: it is kept from the engine (which pans from
    // mousedown and touchstart) and from the draw tools, but never prevented - preventing it is what would stop the
    // browser putting the caret where it was pressed. A double-click in it picks a word rather than zooming the map.
    const keep = e => { if (marker._mbTextOn) e.stopPropagation(); };
    for (const type of ['mousedown', 'touchstart', 'pointerdown', 'dblclick']) ta.addEventListener(type, keep);

    // The right button on a box nobody is writing in is the object's menu: the press does not put the caret in on the
    // way (a box that has it answers with the browser's own menu, below).
    ta.addEventListener('mousedown', e => { if (e.button === 2 && !focused(ta)) e.preventDefault(); });

    // And while it is closed the press is the object's, so the box owes a caret: it is put in at the release, where
    // the words were clicked (see caretFromClick). Whether it is owed is read at the press, because the press itself
    // is what picks the text and opens its box.
    const owe = () => { ta._mbCaretOwed = ta.readOnly; };
    ta.addEventListener('mousedown', owe);
    ta.addEventListener('touchstart', owe);
    ta.addEventListener('click', e => {
      const owed = ta._mbCaretOwed;
      ta._mbCaretOwed = false;
      if (owed) caretFromClick(marker, e);
    });
  }

  /* A right-click in the words being written opens the browser's own menu, with copy and paste in it. The map keeps
   * that menu away from everything it holds (js/mapkit/html.js, js/mapkit/map.js), so the event is taken before it
   * gets there; nothing is prevented, and the menu opens. */
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('contextmenu', e => {
      const ta = e.target;
      if (ta && ta._mbWired && !ta.readOnly && focused(ta)) e.stopPropagation();
    }, true);
  }

  edit.text = {
    // The box of a text, as the map has just drawn it: what writing in it is made of (js/mapkit/html.js calls this).
    attach(marker) {
      const box = marker && marker.textBox;
      if (!box) return;
      box.enable = () => enable(marker);
      box.disable = () => disable(marker);
      box.enabled = () => !!marker._mbTextOn;
      box.focus = () => focus(marker);
      box.blur = () => { const ta = boxOf(marker); if (focused(ta)) ta.blur(); return box; };
      box.hasFocus = () => focused(boxOf(marker));
      wire(marker);
      // It was open when the map drew it again (a restyle replaces the element): it stays open, and the box it is
      // open on is the one on the page now.
      if (marker._mbTextOn) enable(marker);
    }
  };
})(window.MB);
