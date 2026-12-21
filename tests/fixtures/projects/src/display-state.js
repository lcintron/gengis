// Not a fixture: the display state that every saved project carries besides its objects, written out for the
// fixtures to state rather than inherit. Without it a fixture's saved file would take these from whatever a fresh
// browser happens to default to, and a change to one of those defaults - a different starting base map, another
// live-traffic source, another default style - would force every fixture to be generated again for a reason that
// has nothing to do with the fixture. Each fixture spreads this and then says where it differs.
'use strict';

// The default style a new object starts from, and a measurement's (js/features.js, MB.defaultStyle and
// MB.defaultMeasureStyle, as they were when these fixtures were generated).
const SHAPE = {
  color: '#e4572e', weight: 3, opacity: 1, dash: 'solid',
  fill: true, fillColor: '#e4572e', fillOpacity: 0.25, fillPattern: 'solid',
  textColor: '#ffffff', textSize: 14, textBg: '#1b1f27', textBgOn: true, textBgOpacity: 1, textFont: 'default',
  textShadowOn: true, textShadowColor: '#000000', textShadowOpacity: 0.6, textShadowBlur: 2, textShadowOffset: 0,
  textBold: false, textItalic: false, textUnderline: false, textStrike: false,
  textAlign: 'center', textHAnchor: 'center', textVAnchor: 'middle', textScale: 'screen'
};
const MEASURE = { color: '#ffd166', weight: 3, opacity: 1, dash: 'solid', fill: true, fillColor: '#ffd166', fillOpacity: 0.18 };

// The base maps a fixture can name. A project names its base map by the tile address, never by this build's key.
const BASEMAPS = {
  osm: { name: 'OpenStreetMap', tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', options: { cartoLabels: 'all' } },
  cartoLight: { name: 'CARTO Light (Positron)', tiles: 'https://{s}.basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png', options: { cartoLabels: 'all' } },
  esriSat: { name: 'Esri World Imagery', tiles: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', options: { cartoLabels: 'all' } }
};

module.exports = {
  SHAPE, MEASURE, BASEMAPS,
  // Everything but the base map, which each fixture names for itself.
  state: {
    tileProviders: [],
    customDataSources: [],
    dataSources: [],
    dataOpacity: 1,
    liveTraffic: {
      sources: [
        { kind: 'receiver', uri: '', enabled: false, refreshSeconds: 1 },
        { uri: 'https://adsb.lol', enabled: false, refreshSeconds: 10 },
        { uri: 'https://adsb.fi', enabled: false, refreshSeconds: 2 }
      ],
      hiddenTypes: [], labels: true, ground: true
    },
    vesselTraffic: {
      sources: [
        { kind: 'receiver', uri: '', enabled: false, refreshSeconds: 2 },
        { uri: 'https://aisstream.io', enabled: false }
      ],
      hiddenTypes: [], labels: true, stationary: true
    },
    drones: { connection: 'ws', uri: '', enabled: false, labels: true, trails: true },
    placeLabels: { countries: true, cities: true, marine: true },
    magneticDeclination: { enabled: false },
    mgrsGrid: { enabled: false },
    latlonGrid: { enabled: false },
    gridLabels: 'edges',
    autoColor: true,
    defaults: { shape: SHAPE, measure: MEASURE }
  }
};
