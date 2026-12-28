/* GenGIS - writing in a text: the keyboard going into the box and out of it again, the words reaching the project,
 * and the box keeping the size of what it holds.
 *
 * The box itself belongs to the map (js/mapkit/html.js draws a text as a marker whose element holds a textarea, and
 * sizes it); what is here is everything about writing in one, which is what the previous drawing plugin did:
 *
 *   - enable() opens it for writing, disable() closes it again. Only the object the Select tool has picked is open
 *     (js/edit/handles.js), so a press anywhere else is a press on the map, as it always was.
 *   - the box says what happens to it in the three events the app listens for: pm:textchange while it is written
 *     in, pm:textfocus and pm:textblur as the keyboard arrives and leaves. js/features.js decides what each means
 *     for the project - a draft that holds nothing leaves no trace, words typed are one undo step, a text emptied
 *     on purpose is removed and says so.
 *   - while it is open the press in it is the caret's: the map neither pans nor draws from it, a click in it is not
 *     a click on the map, and a double-click picks a word instead of zooming. While it is closed the press goes on
 *     to the map, which is what picks the object.
 *
 * The box is sized to its words on every keystroke, and the words sit around the text's own point whatever that
 * size is (js/features.js anchors it), so the text stays on its place while it is written in - on a map that is
 * turned or tilted as well, where the place is asked of the engine and the box itself stays upright.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const edit = MB.edit = MB.edit || {};
  const boxOf = marker => (marker && marker.pm && marker.pm.textArea) || null;
  const focused = ta => !!(ta && typeof document !== 'undefined' && document.activeElement === ta);

  // Opened for writing: the caret may go in, the words may change, and the presses in it are the box's own.
  function enable(marker) {
    const ta = boxOf(marker);
    if (!ta) return marker.pm;
    marker._mbTextOn = true;
    ta.readOnly = false;
    ta.classList.remove('pm-disabled');
    ta.style.userSelect = '';
    ta._mbDisableClick = true; // js/mapkit/html.js: a click in it never reaches the map
    // The keyboard goes into it: one click on a text is enough to write in it, which is what it has always been
    // (there the press itself put the caret in, a box that cannot be written in taking the keyboard all the same).
    // If it has the keyboard already - a text put back into edit mode while the caret is in it, which is what
    // clicking inside a box just written in does - then nothing else would say so, and no blur of ours would follow
    // it either, so the app would never hear that the box was left.
    if (focused(ta)) marker.fire('pm:textfocus');
    else ta.focus({ preventScroll: true });
    return marker.pm;
  }

  // Closed again: the keyboard goes first, so that what the box says is still its words when the app is told it was
  // left (js/features.js decides there whether a text was emptied on purpose).
  function disable(marker) {
    const ta = boxOf(marker);
    if (!ta) return marker.pm;
    marker._mbTextOn = false;
    if (focused(ta)) ta.blur();
    ta.readOnly = true;
    ta.classList.add('pm-disabled');
    ta.style.userSelect = 'none';
    ta._mbDisableClick = false;
    return marker.pm;
  }

  // The caret into the box. It throws when the text is not open for writing, which is what every caller is written
  // around: they select the text first and let the throw by if that did not open it (a locked object, a hidden one).
  function focus(marker) {
    const ta = boxOf(marker);
    if (!ta || !marker._mbTextOn) throw new Error('The text is not open for writing');
    ta.focus({ preventScroll: true });
    return marker.pm;
  }

  // Everything the box tells the app, and everything it keeps to itself. Set up once per box: the map gives a text
  // that was hidden and shown again the same box back (js/mapkit/html.js), so the listeners are still on it.
  function wire(marker) {
    const ta = boxOf(marker);
    if (!ta || ta._mbWired) return;
    ta._mbWired = true;

    ta.addEventListener('input', () => {
      const text = ta.value;
      // sized to what it holds now, by the map's own sizing (pm.setText writes the value and sizes the box)
      try { marker.pm.setText(text); } catch (err) { /* no box of its own yet */ }
      marker.fire('pm:textchange', { text });
    });
    ta.addEventListener('focus', () => marker.fire('pm:textfocus'));
    ta.addEventListener('blur', () => marker.fire('pm:textblur'));

    // While the box is open, the press in it belongs to the caret: it is kept from the engine (which pans from
    // mousedown and touchstart) and from the draw tools, but never prevented - preventing it is what would stop the
    // browser putting the caret where it was pressed. A double-click in it picks a word rather than zooming the map.
    const keep = e => { if (marker._mbTextOn) e.stopPropagation(); };
    for (const type of ['mousedown', 'touchstart', 'pointerdown', 'dblclick']) ta.addEventListener(type, keep);
  }

  edit.text = {
    // The box of a text, as the map has just drawn it: what writing in it is made of (js/mapkit/html.js calls this).
    attach(marker) {
      const pm = marker && marker.pm;
      if (!pm) return;
      pm.enable = () => enable(marker);
      pm.disable = () => disable(marker);
      pm.enabled = () => !!marker._mbTextOn;
      pm.focus = () => focus(marker);
      pm.blur = () => { const ta = boxOf(marker); if (focused(ta)) ta.blur(); return pm; };
      pm.hasFocus = () => focused(boxOf(marker));
      wire(marker);
      // It was open when the map drew it again (a restyle replaces the element): it stays open, and the box it is
      // open on is the one on the page now.
      if (marker._mbTextOn) enable(marker);
    }
  };
})(window.MB);
