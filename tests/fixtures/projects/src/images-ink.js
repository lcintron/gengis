// A hand-written project of placed images and ink: an image library of one vector and one raster entry, an image
// pinned to its point and one laid on the ground (in meters, turned and see-through), and three ink strokes - pen,
// highlighter, and one saved before strokes recorded their tip. The .gengis file beside it is what the app saves
// after loading this.
'use strict';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20" rx="3" fill="#44aaff"/><circle cx="10" cy="10" r="6" fill="#ffffff"/></svg>';
// A 2x2 transparent PNG, as small as one gets.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M/wn4EIwDiqkL4KAV6+Ef0LTCGeAAAAAElFTkSuQmCC';

const L1 = 'lay-pictures', L2 = 'lay-annotations';

const BASE = {
  color: '#e4572e', weight: 3, opacity: 1, dash: 'solid',
  fill: true, fillColor: '#e4572e', fillOpacity: 0.25, fillPattern: 'solid',
  textColor: '#ffffff', textSize: 14, textBg: '#1b1f27', textBgOn: true, textBgOpacity: 1, textFont: 'default',
  textShadowOn: true, textShadowColor: '#000000', textShadowOpacity: 0.6, textShadowBlur: 2, textShadowOffset: 0,
  textBold: false, textItalic: false, textUnderline: false, textStrike: false,
  textAlign: 'center', textHAnchor: 'center', textVAnchor: 'middle', textScale: 'screen'
};

module.exports = {
  format: 'gengis-project', schema: 2,
  id: 'fixture-images-ink',
  name: 'Images and ink fixture',
  units: { system: 'nautical', shortDistances: 'm', coordinates: 'dm' },
  editing: { showMeasurements: false, continueDrawing: true, snapping: true },
  layers: [
    { id: L1, name: 'Pictures', visible: true, locked: false, grouped: false },
    { id: L2, name: 'Annotations', visible: true, locked: false, grouped: false }
  ],
  activeLayer: L1,
  view: { lat: 40.75, lng: -73.99, zoom: 14 },
  svgLibrary: {
    'img-badge': { id: 'img-badge', name: 'Badge.svg', dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SVG), aspect: 2, width: 40, height: 20 },
    'img-dot': { id: 'img-dot', name: 'Dot.png', dataUrl: PNG, aspect: 1, width: 2, height: 2, kind: 'raster' }
  },
  features: [
    // a symbol: the same size on screen at every zoom, turned and a little see-through
    { id: 'sv-pin', layerId: L1, type: 'svg', name: 'Badge', style: Object.assign({}, BASE), latlng: [40.7540, -73.9930],
      svg: { svgId: 'img-badge', mode: 'pin', rotation: 15, opacity: 0.9, width: 64 },
      label: { show: true, v: 'top', h: 'center', size: 12, color: '#ffffff', bg: true, scale: 'screen' } },
    // a picture on the ground: its width is meters, so it grows and shrinks with the map
    { id: 'sv-ground', layerId: L1, type: 'svg', name: 'Site plan "north" 🧭', style: Object.assign({}, BASE), latlng: [40.7480, -73.9860],
      svg: { svgId: 'img-dot', mode: 'ground', rotation: 20, opacity: 0.6, width: 300 }, showMeasures: ['position'] },

    // ink: a pen stroke, a highlighter stroke, and one from before strokes recorded their tip
    { id: 'nk-pen', layerId: L2, type: 'ink', name: '', style: { color: '#eb5757', weight: 2.5, opacity: 1, dash: 'solid', fill: false, ink: 'pen' },
      latlngs: [[40.7520, -73.9960], [40.7524, -73.9952], [40.7518, -73.9944], [40.7526, -73.9936]] },
    { id: 'nk-high', layerId: L2, type: 'ink', name: '', style: { color: '#f2ff00', weight: 16, opacity: 0.45, dash: 'solid', fill: false, ink: 'highlighter' },
      latlngs: [[40.7500, -73.9960], [40.7506, -73.9940], [40.7498, -73.9920]] },
    { id: 'nk-old', layerId: L2, type: 'ink', name: '', style: { color: '#2f80ed', weight: 4, opacity: 1, dash: 'solid', fill: false },
      latlngs: [[40.7470, -73.9960], [40.7476, -73.9946]] }
  ],
  dataSources: [],
  autoColor: true
};
