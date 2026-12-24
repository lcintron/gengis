/* GenGIS map kit - what this build cannot do yet, and the temporary pieces that hold the rest of the app together
 * while it cannot.
 *
 * TEMPORARY, ALL OF IT. The map engine is being replaced (MapLibre GL JS); the map, the view, the base maps and the
 * project data are ported, and everything drawn on the map is not. This file is the one place that says so:
 *   - MB.pending.areas: the parts of the app that are not ported, each with the sentence the interface shows on the
 *     control it has had to switch off. js/ui.js disables a tool or a panel by asking here, so a feature is never
 *     half-available: it is either there or visibly refused.
 *   - MB.pending.standIns: every stand-in below, written down so that none is forgotten when its area lands.
 *   - window.L = MB.kit: the app's ~250 L.* call sites go on saying what they said. The name is renamed away in one
 *     mechanical commit at the end of the port.
 * This file, tests/e2e/pending.js and tests/parity/pending-at-switch.json are deleted together when the port is
 * complete; tests/parity.test.js holds the three to each other until then.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  const kit = MB.kit;

  // One line per area, in the words the interface uses on a switched-off control. The names are the same ten the
  // browser suite's list uses (tests/e2e/pending.js), so the two lists can be read against each other.
  const AREAS = {
    tiles: 'Blended base maps are not available in this build yet',
    markers: 'Pins, icons, labels and popups are not drawn in this build yet',
    shapes: 'Lines, shapes, circles and pictures are not drawn in this build yet',
    edit: 'Moving and reshaping objects is not available in this build yet',
    draw: 'Drawing and measuring are not available in this build yet',
    text: 'Text boxes are not available in this build yet',
    ink: 'Freehand annotation is not available in this build yet',
    data: 'Data layers, imported files and live traffic are not available in this build yet',
    export: 'Exporting a picture or a PDF is not available in this build yet'
  };

  // Every temporary piece this build rests on, and what takes it away. Nothing here survives the port.
  const STAND_INS = [
    ['window.L = MB.kit', 'the app keeps calling the kit L until the one rename commit at the end of the port'],
    ['MB.map.pm', 'an inert stand-in for the drawing plugin, so js/tools.js runs unchanged until js/edit/ lands (M5, M6)'],
    ['L.canvas, L.svg, L.TileLayer, L.tileLayer', 'inert stand-ins for the drawing and tile classes of the previous library (M2, M4)'],
    ['L.CRS.EPSG4326', 'a marker for the one projection a WMS base map may be addressed in; the real one comes with the WMS work (M2)'],
    ['MB.cloud switched off', 'cloud sync is off while anything is on this list: a build with gaps must never sync a project to an account released installs share'],
    ['js/ui.js: PENDING_UI', 'the tools and panels of the areas above, disabled with the reason, and the gate every other route to them is refused by (MB.pendingWhy, MB.refusePending: the letter keys, the map menu, the icon picker, a dropped file, ?poi=, MB.tools.set)']
  ];

  MB.pending = {
    AREAS,
    STAND_INS,
    // Whether the app still owes this area. An area that is not named here is ported.
    has(area) { return Object.prototype.hasOwnProperty.call(AREAS, area); },
    // Why a control is switched off, for its title: the area's own sentence. Only a name the list really carries -
    // "constructor" and the rest of Object's own names are no areas, and must not answer with one of those.
    why(area) { return this.has(area) ? AREAS[area] : ''; },
    list() { return Object.keys(AREAS); },
    count() { return Object.keys(AREAS).length; },
    // Nothing of a project may be sent anywhere while anything is on this list.
    syncAllowed() { return this.count() === 0; }
  };

  /* ---------------------------------------------------------------- the alias */

  window.L = kit;

  /* ---------------------------------------------------------------- the stand-ins */

  const noop = function () { return this; };

  // The drawing plugin the editing work replaces (M5, M6). js/tools.js arms and disarms draw modes through this on
  // every tool change, including the switch to Select at start-up; with the draw tools disabled (js/ui.js) nothing
  // ever asks it to draw.
  const drawModes = {};
  for (const shape of ['Marker', 'Text', 'Line', 'Polygon', 'Rectangle', 'Circle', 'CircleMarker']) {
    drawModes[shape] = { setOptions: noop, getOptions: () => ({}), enable: noop, disable: noop, enabled: () => false };
  }
  kit.Map.addInitHook(function () { this.pm = kit.pmStandIn(); });
  kit.pmStandIn = () => ({
    Draw: drawModes,
    globalOptions: {},
    setGlobalOptions(options) { Object.assign(this.globalOptions, options); return this; },
    getGlobalOptions() { return this.globalOptions; },
    setPathOptions: noop,
    enableDraw: noop,
    disableDraw: noop,
    globalDrawModeEnabled: () => false,
    globalEditModeEnabled: () => false,
    globalDragModeEnabled: () => false,
    getGeomanLayers: () => [],
    addControls: noop,
    removeControls: noop
  });

  // The previous library's renderers and tile layers, as far as a path that is not ported can reach them. Each keeps
  // what it was given and does nothing with it; none of them is on any path this build runs, because every area that
  // reaches one is on the list above and the interface refuses it.
  const inert = options => ({ options: options || {}, addTo: noop, remove: noop, on: noop, off: noop, once: noop });
  kit.canvas = options => inert(options);
  kit.svg = options => inert(options);
  kit.TileLayer = Object.assign(function () {}, { extend: () => function () {}, prototype: {}, WMS: function () {} });
  kit.tileLayer = Object.assign(url => inert({ url }), { wms: url => inert({ url }) });

  // The one projection a base map may ask to be addressed in besides the map's own (js/store.js: a WMS provider with
  // crs: 'EPSG:4326'). WMS base maps are not ported (M2), so this is a marker and nothing more - but whoever builds
  // the WMS layer must export the very object the layer then compares by identity: the library decided the axis
  // order of a 1.3.0 request by `this._crs === L.CRS.EPSG4326`, so a second object of the same shape would silently
  // send latitude and longitude the wrong way round. It carries the two members such a comparison is written around.
  kit.CRS = {
    EPSG4326: { code: 'EPSG:4326', project: latlng => kit.point(latlng.lng, latlng.lat) }
  };
})(window.MB);
