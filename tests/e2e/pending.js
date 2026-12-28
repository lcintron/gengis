'use strict';
// The cases of the browser suite the app cannot pass yet, while the map engine is being replaced. One entry per
// line: [spec file, the case's title or a pattern for it, the area of the app it is waiting for].
//
// What it is for: from the commit that switches the engine until the port is complete, the suite cannot pass whole.
// This is the one place that says which cases are allowed to be red, so that "the suite passes apart from these"
// means something a reader can check. tests/e2e/support/app.js skips a listed case by default (its area is the skip
// reason), and with GENGIS_PENDING=audit runs it and expects it to fail - a listed case that passes fails the run,
// and so does an entry that matches no case.
//
// The rules, which the tests in tests/parity.test.js hold this file to:
//   - Entries may only be removed. Nothing is ever added after the list is first filled: at the switch commit the
//     list is copied to tests/parity/pending-at-switch.json and frozen, and the current list must stay a subset of
//     that copy, so a case that passed at the switch can never be parked later.
//   - A case is listed because the app refuses an area it has not ported, never because the case is flaky or
//     awkward. If a listed case passes, its entry goes.
//   - This file, the frozen copy and the app's own list of unported areas must all be gone before any pull request:
//     an empty list is not the end of the port, a deleted one is.
//
// Matching: the spec file is named as it is under tests/e2e/ ('draw.spec.js'). The title is the case's own title as
// the spec writes it, with any describe titles in front of it joined by ' > ' (this suite writes none); a string
// must equal that title, and a regular expression is tested against it, which is how a family of cases written in a
// loop is listed in one line. The same entry covers every project the case runs in (chromium, mobile, sw,
// sw-installed, dpr2) - an area is not ported per project.

// The parts of the app a case can be waiting for. The set is fixed by this list: no area is ever added afterwards,
// and an area whose last entry goes is struck from here too, so counting the areas left is counting what the port
// still owes. The app's own list of the same areas is js/mapkit/pending.js, and tests/parity.test.js holds the two
// to each other. ("view" - the camera and the map's own furniture: the zoom buttons, the scale bar, the status line,
// the credits - is not here: it is what the switch commit ported.)
const AREAS = [
  'edit',    // moving and reshaping what is already there
  'draw',    // making new objects, measuring among them
  'text',    // text boxes
];

// [spec file, title or pattern, area] - one per line, grouped by the spec file they are in. Filled from one whole
// run of the suite at the commit that switched the engine: every case that did not pass is here, and nothing else.
const ENTRIES = [
  // draw.spec.js
  ['draw.spec.js', 'a finger drags out a rectangle with the setting off, and its corner lands under the finger', 'draw'],
  ['draw.spec.js', 'every tool has its key, and the same key again puts the tool away', 'text'],

  // edit.spec.js
  ['edit.spec.js', 'a text is turned by the angle in Properties, and keeps it across a save and an open', 'edit'],

  // identify.spec.js
  ['identify.spec.js', 'a text is written in from its own menu and from Properties', 'text'],

  // live.spec.js
  ['live.spec.js', 'a click on an aircraft opens details that follow it, and a drawing tool keeps the click', 'draw'],

  // mobile.spec.js

  // text.spec.js
  ['text.spec.js', 'a save while an emptied box still has the keyboard does not save the text blank', 'text'],
  ['text.spec.js', 'clicking inside a text just written in still leaves the blur rule to the app', 'text'],
  ['text.spec.js', 'undo and redo with a text selected and the keyboard in Properties keep history whole', 'text'],
  ['text.spec.js', 'choosing Text again before the pointer crosses the map leaves no cursor marker behind', 'text'],
  ['text.spec.js', 'the Text tool waits while its layer is hidden: the click says so and leaves nothing behind', 'text'],
  ['text.spec.js', 'placing a text and writing in it is one undo step; a box left empty leaves no trace', 'text'],
  ['text.spec.js', 'a text on a hidden layer still says what was typed after a reload', 'text'],
  ['text.spec.js', 'a text that is already empty is left alone when the user clicks away from it', 'text'],
  ['text.spec.js', 'a text written in and then emptied is removed cleanly: one undo brings its words back', 'text'],
  ['text.spec.js', 'a save landing between a new text\'s first character and its commit saves nothing of the box', 'text'],
];

module.exports = { AREAS, ENTRIES };
