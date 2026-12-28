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
//     that copy, so a case that passed at the switch can never be parked later. An entry keeps its identity by the
//     case it matches (its spec file and title), not by the area it is under: a case that needs two areas was
//     listed under one of them, and when that one is ported the entry moves to the other - which must itself be an
//     area the app still refuses.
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
];

// [spec file, title or pattern, area] - one per line, grouped by the spec file they are in. Filled from one whole
// run of the suite at the commit that switched the engine: every case that did not pass is here, and nothing else.
// What is left of it is what the port still owes; the groups below are only what is left in each spec file.
const ENTRIES = [
];

module.exports = { AREAS, ENTRIES };
