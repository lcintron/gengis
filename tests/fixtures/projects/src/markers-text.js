// A hand-written project of markers and texts: every marker shape and both icon-marker outlines, a turned icon,
// every font, every weight and decoration, both background states, every alignment, all nine anchors, text that
// scales with the map, a turned text, an empty one, a multi-line one, and one on a hidden layer (whose box is
// never on the map, so only the model can say what it holds). The .gengis file beside it is what the app saves
// after loading this.
'use strict';

const BASE = {
  color: '#e4572e', weight: 3, opacity: 1, dash: 'solid',
  fill: true, fillColor: '#e4572e', fillOpacity: 0.25, fillPattern: 'solid',
  textColor: '#ffffff', textSize: 14, textBg: '#1b1f27', textBgOn: true, textBgOpacity: 1, textFont: 'default',
  textShadowOn: true, textShadowColor: '#000000', textShadowOpacity: 0.6, textShadowBlur: 2, textShadowOffset: 0,
  textBold: false, textItalic: false, textUnderline: false, textStrike: false,
  textAlign: 'center', textHAnchor: 'center', textVAnchor: 'middle', textScale: 'screen'
};
const style = o => Object.assign({}, BASE, o);
const label = o => Object.assign({ show: true, v: 'top', h: 'center', size: 12, color: '#ffffff', bg: true, scale: 'screen' }, o);

const L1 = 'lay-marks', L2 = 'lay-notes', L3 = 'lay-quiet';
const FONTS = ['default', 'arial', 'verdana', 'trebuchet', 'georgia', 'times', 'courier', 'impact'];
const H = ['left', 'center', 'right'], V = ['top', 'middle', 'bottom'];

// A place of its own for the nth object of a row.
const spot = (row, i) => [40.700 + row * 0.010, -74.040 + i * 0.009];

const features = [
  // every marker shape, each at its own size
  { id: 'mk-pin', layerId: L1, type: 'marker', name: 'Pin "one"', style: style({ markerShape: 'pin' }), latlng: spot(0, 0), label: label({ h: 'left' }) },
  { id: 'mk-dot', layerId: L1, type: 'marker', name: 'Dot 🔵', style: style({ markerShape: 'dot', markerSize: 12, color: '#2f80ed' }), latlng: spot(0, 1), label: label({ h: 'right' }) },
  { id: 'mk-diamond', layerId: L1, type: 'marker', name: 'Diamond', style: style({ markerShape: 'diamond', markerSize: 20, color: '#27ae60' }), latlng: spot(0, 2), showMeasures: ['position'] },
  { id: 'mk-square', layerId: L1, type: 'marker', name: 'Square', style: style({ markerShape: 'square', markerSize: 28, color: '#9b51e0' }), latlng: spot(0, 3) },
  { id: 'mk-triangle', layerId: L1, type: 'marker', name: 'Triangle', style: style({ markerShape: 'triangle', markerSize: 36, color: '#f2c94c' }), latlng: spot(0, 4), locked: true },
  // icon markers: outlined and not, one turned, one large
  { id: 'mk-icon-halo', layerId: L1, type: 'marker', name: 'plane', style: style({ markerShape: 'icon', markerIcon: 'plane', markerHalo: true }), latlng: spot(1, 0) },
  { id: 'mk-icon-plain', layerId: L1, type: 'marker', name: 'anchor', style: style({ markerShape: 'icon', markerIcon: 'anchor', markerHalo: false }), latlng: spot(1, 1) },
  { id: 'mk-icon-turned', layerId: L1, type: 'marker', name: 'Turned icon', style: style({ markerShape: 'icon', markerIcon: 'plane', markerHalo: true, markerRotation: 45 }), latlng: spot(1, 2) },
  { id: 'mk-icon-big', layerId: L1, type: 'marker', name: 'Large icon', style: style({ markerShape: 'icon', markerIcon: 'anchor', markerSize: 40, color: '#00b8d9' }), latlng: spot(1, 3), zoom: { on: true, op: '<', level: 15 } },

  // a text in each font
  ...FONTS.map((f, i) => ({ id: 'tx-font-' + f, layerId: L2, type: 'text', name: '', style: style({ textFont: f, textSize: 16 }), latlng: spot(2, i), text: 'Font ' + f })),

  // weights, decorations, background, shadow and alignment
  { id: 'tx-bold', layerId: L2, type: 'text', name: '', style: style({ textBold: true, textSize: 20 }), latlng: spot(3, 0), text: 'Bold' },
  { id: 'tx-italic', layerId: L2, type: 'text', name: '', style: style({ textItalic: true }), latlng: spot(3, 1), text: 'Italic' },
  { id: 'tx-underline', layerId: L2, type: 'text', name: '', style: style({ textUnderline: true }), latlng: spot(3, 2), text: 'Underlined' },
  { id: 'tx-strike', layerId: L2, type: 'text', name: '', style: style({ textStrike: true }), latlng: spot(3, 3), text: 'Struck through' },
  { id: 'tx-nobg', layerId: L2, type: 'text', name: '', style: style({ textBgOn: false, textColor: '#ffd166' }), latlng: spot(3, 4), text: 'No background' },
  { id: 'tx-bg-faint', layerId: L2, type: 'text', name: '', style: style({ textBg: '#2f80ed', textBgOpacity: 0.35 }), latlng: spot(3, 5), text: 'Faint background' },
  { id: 'tx-noshadow', layerId: L2, type: 'text', name: '', style: style({ textShadowOn: false }), latlng: spot(3, 6), text: 'No shadow' },
  { id: 'tx-shadow', layerId: L2, type: 'text', name: '', style: style({ textShadowColor: '#2f80ed', textShadowOpacity: 0.9, textShadowBlur: 6, textShadowOffset: 2 }), latlng: spot(3, 7), text: 'Blue shadow' },
  { id: 'tx-align-left', layerId: L2, type: 'text', name: '', style: style({ textAlign: 'left' }), latlng: spot(4, 0), text: 'Left\naligned' },
  { id: 'tx-align-center', layerId: L2, type: 'text', name: '', style: style({ textAlign: 'center' }), latlng: spot(4, 1), text: 'Center\naligned' },
  { id: 'tx-align-right', layerId: L2, type: 'text', name: '', style: style({ textAlign: 'right' }), latlng: spot(4, 2), text: 'Right\naligned' },

  // all nine anchors: where the block sits around the point it is pinned to
  ...H.map((h, i) => V.map((v, j) => ({
    id: `tx-anchor-${h}-${v}`, layerId: L2, type: 'text', name: '',
    style: style({ textHAnchor: h, textVAnchor: v, textSize: 12 }), latlng: spot(5 + j, i), text: `${h} ${v}`
  }))).reduce((a, b) => a.concat(b), []),

  // scaling with the map (its size is textSize at textRefZoom), turned, empty, and on a layer that is hidden
  { id: 'tx-mapscale', layerId: L2, type: 'text', name: '', style: style({ textScale: 'map', textRefZoom: 12, textSize: 18 }), latlng: spot(8, 0), text: 'Grows with the map' },
  { id: 'tx-turned', layerId: L2, type: 'text', name: '', style: style({ textSize: 16 }), latlng: spot(8, 1), text: 'Turned 30°', rotation: 30 },
  { id: 'tx-empty', layerId: L2, type: 'text', name: '', style: style({}), latlng: spot(8, 2), text: '' },
  { id: 'tx-multiline', layerId: L2, type: 'text', name: '', style: style({ textAlign: 'left' }), latlng: spot(8, 3), text: 'Three lines\nof "text" &\none more 🧭' },
  { id: 'tx-hidden', layerId: L3, type: 'text', name: '', style: style({ textSize: 15 }), latlng: spot(8, 4), text: 'On a hidden layer' },
  { id: 'tx-zoomed', layerId: L2, type: 'text', name: '', style: style({}), latlng: spot(8, 5), text: 'Only when zoomed in', zoom: { on: true, op: '>', level: 14 } }
];

module.exports = {
  format: 'gengis-project', schema: 2,
  id: 'fixture-markers-text',
  name: 'Markers and text fixture',
  units: { system: 'metric', shortDistances: 'm', coordinates: 'dd' },
  editing: { showMeasurements: false, continueDrawing: true, snapping: true },
  layers: [
    { id: L1, name: 'Markers', visible: true, locked: false, grouped: false },
    { id: L2, name: 'Notes', visible: true, locked: false, grouped: false },
    { id: L3, name: 'Quiet notes', visible: false, locked: false, grouped: false }
  ],
  activeLayer: L2,
  view: { lat: 40.73, lng: -74.0, zoom: 12 },
  features,
  svgLibrary: {},
  dataSources: [],
  autoColor: true
};
