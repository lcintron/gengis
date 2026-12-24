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
  'tiles',   // base maps that are several pictures stacked per tile, and the addresses of their sublayers
  'markers', // what the map shows as HTML: pins, icons, labels, tips, popups
  'shapes',  // lines, polygons, rectangles, circles, ground images: what is drawn on the map
  'edit',    // moving and reshaping what is already there
  'draw',    // making new objects, measuring among them
  'text',    // text boxes
  'ink',     // freehand ink and the eraser
  'data',    // data layers, imported files, identify, track logs, live traffic
  'export'   // pictures and PDF
];

// [spec file, title or pattern, area] - one per line, grouped by the spec file they are in. Filled from one whole
// run of the suite at the commit that switched the engine: every case that did not pass is here, and nothing else.
const ENTRIES = [
  // draw.spec.js: 43 cases (draw)
  ['draw.spec.js', 'a circle being drawn keeps the center it was given when a setting is changed', 'draw'],
  ['draw.spec.js', 'unticked from the keyboard with the pointer resting on a catch, the click that follows lands where the pointer is', 'draw'],
  ['draw.spec.js', 'the Move tool snaps at the same distance as drawing: a pin let go 17 px from a line end stays there', 'draw'],
  ['draw.spec.js', 'a marker picked with the Select tool follows the setting unticked while it is selected', 'draw'],
  ['draw.spec.js', 'a text held by the Move tool follows the setting too, and its box keeps the words', 'draw'],
  ['draw.spec.js', 'a circle\'s edge handle stops catching the moment the setting is unticked', 'draw'],
  ['draw.spec.js', 'a finger drags out a rectangle with the setting off, and its corner lands under the finger', 'draw'],
  ['draw.spec.js', 'the Line tool: clicks add points, a double-click finishes, Escape gives the line up', 'draw'],
  ['draw.spec.js', 'every tool has its key, and the same key again puts the tool away', 'draw'],
  ['draw.spec.js', 'the tool hint above the map says how to use the tool in hand', 'draw'],
  ['draw.spec.js', '"Keep drawing tool active" unticked while a tool is armed stops the drawing with that tool', 'draw'],
  ['draw.spec.js', '"Keep drawing tool active" ticked while a tool is armed keeps drawing with it', 'draw'],
  ['draw.spec.js', 'a double-click finishes a measurement instead of zooming, and zooms again with Select', 'draw'],
  ['draw.spec.js', 'a line closed on its own first point is saved as a polygon, and says so', 'draw'],
  ['draw.spec.js', 'the Polygon tool: clicks add vertices and a double-click closes the shape', 'draw'],
  ['draw.spec.js', 'the rectangle draws in each of its three modes, and a turned one keeps its corners', 'draw'],
  ['draw.spec.js', 'the Circle tool: two clicks give the radius dragged out, a typed radius places it with one', 'draw'],
  ['draw.spec.js', 'a preset shape is dragged out as a box, keeps its proportions with Shift, and has a default size', 'draw'],
  ['draw.spec.js', 'an image from the library is placed by the next click, pinned or laid on the ground', 'draw'],
  ['draw.spec.js', 'with "Continue drawing" off the tool hands back to Select with the new object selected', 'draw'],
  ['draw.spec.js', 'a point drawn near another shape snaps to its line end, its vertices and its edges', 'draw'],
  ['draw.spec.js', 'with snapping switched off in Settings, nothing snaps', 'draw'],
  ['draw.spec.js', 'the setting takes hold while a tool is armed: off, the next line ignores the one before it; on again, it catches', 'draw'],
  ['draw.spec.js', 'a selected line stops snapping the moment the setting is unticked, and its vertex lands where it is dropped', 'draw'],
  ['draw.spec.js', 'with snapping off, a marker dragged with the Move tool past a line end is dropped where it is let go', 'draw'],
  ['draw.spec.js', 'an undo elsewhere leaves the catch under the pointer where it was', 'draw'],
  ['draw.spec.js', 'the object a catch was on being taken away takes the indicator with it', 'draw'],
  ['draw.spec.js', 'an undo that takes away the object under the pointer leaves nothing caught', 'draw'],
  ['draw.spec.js', 'undo and redo take the drawing back, never the editing settings: snapping stays off, its box stays unticked', 'draw'],
  ['draw.spec.js', 'undo and redo leave the units and the coordinate format as the user last set them', 'draw'],
  ['draw.spec.js', 'a finger that drew a shape leaves no pointer behind: the setting toggled after it catches nothing', 'draw'],
  ['draw.spec.js', 'a pen that drew a shape leaves no pointer behind either', 'draw'],
  ['draw.spec.js', 'a tap leaves no pointer behind either: the setting toggled after it catches nothing', 'draw'],
  ['draw.spec.js', 'a pen hovering over a catch is a pointer like a mouse', 'draw'],
  ['draw.spec.js', 'a finger put down takes away what a mouse left resting on the map', 'draw'],
  ['draw.spec.js', 'a shape finished on a catch and the tool kept active: the indicator is back on the next move', 'draw'],
  ['draw.spec.js', 'ticked again from the keyboard with the pointer still on the catch, the indicator comes back and the click lands on it', 'draw'],
  ['draw.spec.js', 'ticked again with the Circle tool armed: nothing is caught at the center of the map and the center lands under the pointer', 'draw'],
  ['draw.spec.js', 'ticked again after the map moved under a still pointer: the click lands under the pointer', 'draw'],
  ['draw.spec.js', 'ticked again after the map was dragged: the catch under the pointer is the one on the map now', 'draw'],
  ['draw.spec.js', 'toggling the setting with no tool armed draws nothing, arms nothing and moves nothing', 'draw'],
  ['draw.spec.js', 'the setting toggled with the pointer away from the map catches nothing where it last was', 'draw'],
  ['draw.spec.js', 'the Marker tool places a marker where the map was clicked, each in its own palette color', 'draw'],

  // edit.spec.js: 19 cases (edit)
  ['edit.spec.js', 'an ordinary drag does not swallow the click that comes after it', 'edit'],
  ['edit.spec.js', 'the first click after a drag still draws where a tool is armed', 'edit'],
  ['edit.spec.js', 'a midpoint dragged adds a vertex, and a right-click on one takes it away', 'edit'],
  ['edit.spec.js', 'a right-click never takes a marker off the map, and under Select it opens the marker\'s menu', 'edit'],
  ['edit.spec.js', 'the Move tool drags a whole object, and a turned rectangle stays a rectangle', 'edit'],
  ['edit.spec.js', 'the Scale tool resizes from a handle, keeps the shape with Shift, works from the center with Alt, and Escape puts it back', 'edit'],
  ['edit.spec.js', 'the rotate knob turns the selection with a readout, Shift keeps it to 15 degree steps, and Properties sets the angle', 'edit'],
  ['edit.spec.js', 'a circle takes its radius from the handle on its edge and from the Properties field', 'edit'],
  ['edit.spec.js', 'Delete removes the selection, Ctrl+D copies it, and the Undo and Redo buttons walk the steps', 'edit'],
  ['edit.spec.js', 'a style is copied from one object and pasted onto another', 'edit'],
  ['edit.spec.js', 'a locked object is picked and read, but not changed, moved or deleted', 'edit'],
  ['edit.spec.js', 'a grouped layer is picked, moved, resized and deleted as one object', 'edit'],
  ['edit.spec.js', 'style changes made in Properties reach the object: a filled shape takes a click inside it, an unfilled one does not', 'edit'],
  ['edit.spec.js', 'lines and shapes are converted and joined from Properties', 'edit'],
  ['edit.spec.js', 'an image on the ground is moved by its handle, resized and turned', 'edit'],
  ['edit.spec.js', 'a text is turned by the angle in Properties, and keeps it across a save and an open', 'edit'],
  ['edit.spec.js', 'a click picks an object, Shift adds another, and an empty click or Escape lets them go', 'edit'],
  ['edit.spec.js', 'a vertex is dragged to a new place, as one saved step', 'edit'],
  ['edit.spec.js', 'a vertex let go on a catch leaves the object picked, wherever the pointer ended up', 'edit'],

  // elevation.spec.js: 1 case (export)
  ['elevation.spec.js', 'an exported picture carries the base map\'s credit and not the readout\'s', 'export'],

  // export.spec.js: 6 cases (export)
  ['export.spec.js', 'a PNG at 1x is the size of the map, with the shape\'s own fill on it and the map behind the zoom buttons', 'export'],
  ['export.spec.js', 'at 2x the picture is twice the map in each direction, and the shape is where it belongs in it', 'export'],
  ['export.spec.js', 'a PDF is a PDF, and carries the map as a picture of the map\'s own size', 'export'],
  ['export.spec.js', 'a JPEG is a JPEG, and a PDF takes the paper, the orientation and the margins it was given', 'export'],
  ['export.spec.js', 'the base map\'s credits are drawn into the corner of the picture', 'export'],
  ['export.spec.js', 'a selected shape is exported as it looks unselected, and is still selected afterwards', 'export'],

  // fixtures.spec.js: 1 case (shapes)
  ['fixtures.spec.js', 'settings: the project opens with its own base map, units and overlays', 'shapes'],

  // hooks.spec.js: 1 case (data)
  ['hooks.spec.js', 'the aircraft drawn on the map are counted', 'data'],

  // identify.spec.js: 7 cases (markers, shapes, text)
  ['identify.spec.js', 'a click on an object with attributes lists them, and Select picks the one underneath', 'shapes'],
  ['identify.spec.js', 'a popup comes into view where it opens and closes on a click on the map', 'markers'],
  ['identify.spec.js', 'a coordinate search goes to the point and a grid reference outlines its square', 'shapes'],
  ['identify.spec.js', 'an address search lists what the geocoder answered and opens the result with a pin', 'markers'],
  ['identify.spec.js', 'the address the app is opened at puts the map there: lat, lon and zoom, or a place to find', 'markers'],
  ['identify.spec.js', 'a right-click opens the menu of the object, of a multi-selection, or of the map', 'shapes'],
  ['identify.spec.js', 'a text is written in from its own menu and from Properties', 'text'],

  // ink.spec.js: 4 cases (ink)
  ['ink.spec.js', 'a hidden Annotations layer is shown again to be written on, and a locked one refuses with a notice', 'ink'],
  ['ink.spec.js', 'Shift and a drag write a stroke into an Annotations layer of its own, as one step', 'ink'],
  ['ink.spec.js', 'the pen and the highlighter write in the width and color chosen above the map', 'ink'],
  ['ink.spec.js', 'the eraser cuts a stroke it crosses in two, as one step', 'ink'],

  // labels.spec.js: 9 cases (draw, markers, shapes, text)
  ['labels.spec.js', 'an object shows the measurements that are ticked for it, and they follow an edit', 'shapes'],
  ['labels.spec.js', 'the distance tool labels the total and every segment; the area tool labels the area', 'draw'],
  ['labels.spec.js', 'a click on a name label picks the object it names', 'markers'],
  ['labels.spec.js', 'changing the units rewrites every label on the map', 'markers'],
  ['labels.spec.js', 'a text is drawn in the font, size, color, weight, alignment, backing and shadow it is given', 'text'],
  ['labels.spec.js', 'a text sized in pixels stays as it is on screen; one sized on the map grows with it', 'text'],
  ['labels.spec.js', 'an object shows its name on the map where, and as, Properties says', 'markers'],
  ['labels.spec.js', 'a name label set to scale with the map grows with it; one fixed in pixels does not', 'markers'],
  ['labels.spec.js', 'the name of an object appears as a tip once the pointer has rested on it', 'markers'],

  // layers.spec.js: 7 cases (shapes)
  ['layers.spec.js', 'a click where two shapes overlap picks the one in front, within a layer and across layers', 'shapes'],
  ['layers.spec.js', 'an object with a zoom rule is off the map outside it, and shown again while it is selected', 'shapes'],
  ['layers.spec.js', 'an object is moved to another layer, and a new project keeps the view', 'shapes'],
  ['layers.spec.js', 'a click that changes nothing after an undo leaves the redo where it was', 'shapes'],
  ['layers.spec.js', 'layers are added, renamed, duplicated and deleted from the panel, and what is drawn goes to the active one', 'shapes'],
  ['layers.spec.js', 'a hidden layer (or a hidden object) is off the map, and a click where one was picks nothing', 'shapes'],
  ['layers.spec.js', 'an object on a locked layer is picked and read, but not changed, moved or deleted', 'shapes'],

  // live.spec.js: 12 cases (data)
  ['live.spec.js', 'aircraft from a receiver are drawn by type, turned by track, colored by altitude and labeled', 'data'],
  ['live.spec.js', 'an aircraft icon is carried on along its track between reports', 'data'],
  ['live.spec.js', 'a click on an aircraft opens details that follow it, and a drawing tool keeps the click', 'data'],
  ['live.spec.js', 'the altitude legend, the type filters and the ground toggle decide what is drawn', 'data'],
  ['live.spec.js', 'vessels from an AIS receiver are drawn, named and open their details', 'data'],
  ['live.spec.js', 'a feature service loads the features of the view, and a click lists what is at the point', 'data'],
  ['live.spec.js', 'an imported GeoJSON file is listed where it was clicked', 'data'],
  ['live.spec.js', 'the credits name the data sources that are on', 'data'],
  ['live.spec.js', 'a data service of the user\'s own is credited to the service it came from', 'data'],
  ['live.spec.js', 'a data service\'s own copyright text is credited as text, and never as markup', 'data'],
  ['live.spec.js', 'a credit that reads like a name every object has is still shown, and still goes', 'data'],
  ['live.spec.js', 'undo and redo leave a data layer switched on, on the map and in the list', 'data'],

  // mobile.spec.js: 3 cases (draw, markers)
  ['mobile.spec.js', 'the zoom buttons are out of the way on a phone, and the map\'s own buttons take a finger', 'markers'],
  ['mobile.spec.js', 'a finger drags out a rectangle, and tapping twice still draws one', 'draw'],
  ['mobile.spec.js', 'the toolbar moves to the other side of the map and takes the map\'s buttons with it', 'markers'],

  // overlays.spec.js: 6 cases (data, markers, shapes)
  ['overlays.spec.js', 'the lat/long grid draws its labels along the edges, or along the center lines', 'shapes'],
  ['overlays.spec.js', 'the MGRS grid names grid zones from far out and squares close in', 'shapes'],
  ['overlays.spec.js', 'isogonic lines are drawn with their declination, and a click tells it at the point', 'data'],
  ['overlays.spec.js', 'a place name waits for the zoom it belongs to, and a kind switched off takes its own away', 'markers'],
  ['overlays.spec.js', 'my location is drawn with its accuracy, is followed, is found again, and drops a pin', 'markers'],
  ['overlays.spec.js', 'presenter mode puts the editing interface away, and an object still opens its popup', 'shapes'],

  // text.spec.js: 10 cases (text)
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

  // tiles.spec.js: 7 cases (tiles)
  ['tiles.spec.js', 'every base map asks for the tile addresses it has always asked for', 'tiles'],
  ['tiles.spec.js', 'the addresses the page really requests are the pinned ones', 'tiles'],
  ['tiles.spec.js', 'an offline download of the view covers the addresses the map then asks for', 'tiles'],
  ['tiles.spec.js', 'an offline download of a 512 px provider covers the addresses that provider asks for', 'tiles'],
  ['tiles.spec.js', 'an offline download of a WMS base map covers the addresses the map asks for', 'tiles'],
  ['tiles.spec.js', 'a provider whose address names an option of the map library is downloaded as the map asks for it', 'tiles'],
  ['tiles.spec.js', 'an imported ATAK map source becomes the provider it always did', 'tiles'],
];

module.exports = { AREAS, ENTRIES };
