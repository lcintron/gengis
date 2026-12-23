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

// The parts of the app a case can be waiting for. The set is fixed when the list is first filled: no area is ever
// added afterwards, and an area whose last entry goes is struck from here too, so counting the areas left is
// counting what the port still owes.
const AREAS = [
  'view',    // the camera and the map's own furniture: zoom buttons, scale bar, status line, credits
  'tiles',   // base maps, their addresses, offline areas
  'markers', // what the map shows as HTML: pins, icons, labels, tips, popups
  'shapes',  // lines, polygons, rectangles, circles, ground images: what is drawn on the map
  'edit',    // moving and reshaping what is already there
  'draw',    // making new objects, measuring among them
  'text',    // text boxes
  'ink',     // freehand ink and the eraser
  'data',    // data layers, imported files, identify, track logs, live traffic
  'export'   // pictures and PDF
];

// [spec file, title or pattern, area] - one per line. Empty: the app still draws with the engine the suite was
// written against, and every case of it runs.
const ENTRIES = [
];

module.exports = { AREAS, ENTRIES };
