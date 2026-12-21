// A hand-written project of lines, shapes and measurements: every line style, every fill pattern, a shape with a
// hole, one with no fill, an upright and a turned rectangle, a circle, both measurements, and layers that are
// hidden, locked and grouped or carry attribute fields. The .gengis file beside it is what the app saves after
// loading this; tests/e2e/fixtures.spec.js holds the app to that. Names and attributes carry markup, quotes, an
// emoji and a URL, so escaping is exercised wherever a fixture is shown.
'use strict';

// The style a new object got when these fixtures were written (js/features.js, MB.defaultStyle).
const BASE = {
  color: '#e4572e', weight: 3, opacity: 1, dash: 'solid',
  fill: true, fillColor: '#e4572e', fillOpacity: 0.25, fillPattern: 'solid',
  textColor: '#ffffff', textSize: 14, textBg: '#1b1f27', textBgOn: true, textBgOpacity: 1, textFont: 'default',
  textShadowOn: true, textShadowColor: '#000000', textShadowOpacity: 0.6, textShadowBlur: 2, textShadowOffset: 0,
  textBold: false, textItalic: false, textUnderline: false, textStrike: false,
  textAlign: 'center', textHAnchor: 'center', textVAnchor: 'middle', textScale: 'screen'
};
const style = o => Object.assign({}, BASE, o);
// A name label as the app keeps one (js/features.js, MB.defaultLabel).
const label = o => Object.assign({ show: true, v: 'middle', h: 'center', size: 12, color: '#ffffff', bg: true, scale: 'screen' }, o);

const L1 = 'lay-routes', L2 = 'lay-hidden', L3 = 'lay-grouped', L4 = 'lay-survey';

// A line of four points, moved by i so that the fixtures do not all lie on top of one another.
const line = i => [[40.700 + i * 0.004, -74.030], [40.704 + i * 0.004, -74.018], [40.701 + i * 0.004, -74.006], [40.706 + i * 0.004, -73.996]];
// A triangle at a place of its own, as a ring.
const tri = (i, j) => [[[40.730 + j * 0.012, -74.040 + i * 0.016], [40.736 + j * 0.012, -74.030 + i * 0.016], [40.728 + j * 0.012, -74.024 + i * 0.016]]];

module.exports = {
  format: 'gengis-project', schema: 2,
  id: 'fixture-shapes',
  name: 'Shapes fixture 🗺',
  units: { system: 'imperial', shortDistances: 'ft', coordinates: 'dms' },
  editing: { showMeasurements: true, continueDrawing: false, snapping: false },
  layers: [
    { id: L1, name: 'Routes', visible: true, locked: false, grouped: false },
    { id: L2, name: 'Hidden layer', visible: false, locked: false, grouped: false },
    { id: L3, name: 'Grouped & locked', visible: true, locked: true, grouped: true },
    { id: L4, name: 'Survey <script>alert("x")</script>', visible: true, locked: false, grouped: false, fields: ['Site', 'Owner'] }
  ],
  activeLayer: L1,
  view: { lat: 40.72, lng: -74.0, zoom: 12 },
  features: [
    // every line style, with its own weight and opacity
    { id: 'ln-solid', layerId: L1, type: 'line', name: 'Solid route "A"', style: style({ dash: 'solid', weight: 3, color: '#2f80ed' }), latlngs: line(0), showMeasures: ['length'] },
    { id: 'ln-dashed', layerId: L1, type: 'line', name: 'Dashed route', style: style({ dash: 'dashed', weight: 5, opacity: 0.6, color: '#27ae60' }), latlngs: line(1), label: label({ v: 'top', h: 'left' }) },
    { id: 'ln-dotted', layerId: L1, type: 'line', name: 'Dotted route', style: style({ dash: 'dotted', weight: 2, opacity: 0.85 }), latlngs: line(2), label: label({ v: 'top', h: 'center' }) },
    { id: 'ln-dashdot', layerId: L2, type: 'line', name: 'Dash-dot route (hidden layer)', style: style({ dash: 'dashdot', weight: 4, color: '#9b51e0' }), latlngs: line(3), label: label({ v: 'top', h: 'right' }) },
    { id: 'ln-longdash', layerId: L1, type: 'line', name: 'Long-dash route', style: style({ dash: 'longdash', weight: 6, opacity: 0.4 }), latlngs: line(4), visible: false, label: label({ v: 'middle', h: 'left' }) },

    // every fill pattern, then one with the fill off
    { id: 'pg-solid', layerId: L1, type: 'polygon', name: 'Solid fill', style: style({ fillPattern: 'solid', fillOpacity: 0.3 }), latlngs: tri(0, 0), label: label({ v: 'middle', h: 'center' }) },
    { id: 'pg-hachure', layerId: L1, type: 'polygon', name: 'Diagonal fill', style: style({ fillPattern: 'hachure', fillColor: '#2f80ed' }), latlngs: tri(1, 0), label: label({ v: 'middle', h: 'right' }) },
    { id: 'pg-cross', layerId: L1, type: 'polygon', name: 'Cross-hatch fill', style: style({ fillPattern: 'cross', fillColor: '#27ae60' }), latlngs: tri(2, 0), label: label({ v: 'bottom', h: 'left' }) },
    { id: 'pg-horizontal', layerId: L1, type: 'polygon', name: 'Horizontal fill', style: style({ fillPattern: 'horizontal' }), latlngs: tri(0, 1), label: label({ v: 'bottom', h: 'center' }) },
    { id: 'pg-vertical', layerId: L1, type: 'polygon', name: 'Vertical fill', style: style({ fillPattern: 'vertical' }), latlngs: tri(1, 1), label: label({ v: 'bottom', h: 'right' }) },
    { id: 'pg-grid', layerId: L3, type: 'polygon', name: 'Grid fill (grouped layer)', style: style({ fillPattern: 'grid' }), latlngs: tri(2, 1), label: label({ bg: false }) },
    { id: 'pg-dots', layerId: L1, type: 'polygon', name: 'Dotted fill', style: style({ fillPattern: 'dots' }), latlngs: tri(0, 2), label: label({ scale: 'map', refZoom: 12, size: 14 }) },
    { id: 'pg-nofill', layerId: L1, type: 'polygon', name: 'Outline only', style: style({ fill: false, weight: 4 }), latlngs: tri(1, 2), locked: true },
    // a shape with a hole: its outline and the hole in it. It is on the layer that declares attribute fields, and
    // carries a value for each of them (and one field of its own, as an imported object may).
    { id: 'pg-hole', layerId: L4, type: 'polygon', name: 'Shape with a hole', style: style({ fillPattern: 'hachure', fillOpacity: 0.5 }),
      latlngs: [[[40.760, -74.020], [40.772, -74.020], [40.772, -73.996], [40.760, -73.996]], [[40.764, -74.014], [40.768, -74.014], [40.768, -74.002], [40.764, -74.002]]],
      attrs: { Site: 'Pier <b>7</b>', Owner: "O'Hara & Sons", Link: 'https://example.com/site?id=7&ref=a b' } },

    // an upright rectangle, and one turned 30 degrees (its corners are kept, never its bounding box)
    { id: 'rc-upright', layerId: L1, type: 'rectangle', name: 'Upright rectangle', style: style({ fillPattern: 'solid' }),
      latlngs: [[[40.745, -74.030], [40.745, -74.014], [40.752, -74.014], [40.752, -74.030]]], showMeasures: ['perimeter', 'area'] },
    { id: 'rc-turned', layerId: L1, type: 'rectangle', name: 'Rectangle turned 30°', style: style({ fillPattern: 'cross', color: '#f2c94c', fillColor: '#f2c94c' }),
      latlngs: [[[40.7322808, -73.985087], [40.7364167, -73.9819358], [40.7377191, -73.984913], [40.7335833, -73.9880642]]] },

    // a circle, shown only above zoom 13
    { id: 'ci-250', layerId: L1, type: 'circle', name: 'Circle r 250.5 m', style: style({ fillPattern: 'dots', fillOpacity: 0.2 }),
      latlng: [40.715, -73.975], radius: 250.5, zoom: { on: true, op: '>', level: 13 }, showMeasures: ['radius'] },

    // the two measurements: three segments, and an area
    { id: 'ms-line', layerId: L1, type: 'measure-line', name: '', style: style({ color: '#ffd166', fillColor: '#ffd166', fillOpacity: 0.18 }),
      latlngs: [[40.690, -74.040], [40.694, -74.026], [40.688, -74.012], [40.695, -74.000]] },
    { id: 'ms-area', layerId: L1, type: 'measure-area', name: '', style: style({ color: '#ffd166', fillColor: '#ffd166', fillOpacity: 0.18 }),
      latlngs: [[[40.676, -74.036], [40.683, -74.026], [40.674, -74.014]]] }
  ],
  svgLibrary: {},
  dataSources: [],
  autoColor: false,
  gridLabels: 'center',
  latlonGrid: { enabled: true },
  mgrsGrid: { enabled: false },
  magneticDeclination: { enabled: false },
  placeLabels: { countries: true, cities: false, marine: true }
};
