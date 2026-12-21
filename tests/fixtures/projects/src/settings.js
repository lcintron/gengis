// A hand-written project with no objects at all, carrying everything else a project holds: units and coordinate
// format, the editing flags, the view, a custom tile provider as the base map (with the definition traveling
// inside the project), a built-in data source with subsets hidden and a custom one, the data opacity, the live
// traffic, vessel and drone blocks, place names, the lat/long grid, and the defaults new objects start from.
// The .gengis file beside it is what the app saves after loading this.
'use strict';

const TILES = 'https://tiles.example.com/fixture/{z}/{x}/{y}.png';
const FAA = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/';
const CUSTOM_DATA = 'https://gis.example.com/arcgis/rest/services/Fixture/FeatureServer/0';

module.exports = {
  format: 'gengis-project', schema: 2,
  id: 'fixture-settings',
  name: 'Settings fixture',
  units: { system: 'nautical', shortDistances: 'm', coordinates: 'dms' },
  editing: { showMeasurements: false, continueDrawing: false, snapping: false },
  layers: [{ id: 'lay-only', name: 'Layer 1', visible: true, locked: false, grouped: false }],
  activeLayer: 'lay-only',
  features: [],
  svgLibrary: {},
  view: { lat: 47.6062, lng: -122.3321, zoom: 11 },

  // The base map is named by its tile address and how its tiles are fetched, never by this build's internal key.
  basemap: { name: 'Fixture tiles', tiles: TILES, type: 'xyz', tileSize: 256, format: 'image/png', options: { cartoLabels: 'nolabels' } },
  tileProviders: [{ id: 'fx-prov', name: 'Fixture tiles', type: 'xyz', url: TILES, attribution: 'Fixture tiles (test fixture)', maxZoom: 18, subdomains: 'abc', tileSize: 256, layers: '', format: 'image/png' }],

  // One built-in data source (off, with two of its subsets hidden) and one of the user's own, which travels with
  // the project. Both stay off: a fixture fetches nothing.
  dataSources: [
    { uri: FAA + 'FAA_UAS_FacilityMap_Data/FeatureServer/0', name: 'UAS Facility Map (LAANC ceilings)', enabled: false, hidden: ['0', '100'] },
    { uri: CUSTOM_DATA, name: 'Fixture service', enabled: false, hidden: [], custom: true }
  ],
  customDataSources: [{ id: 'fx-data', name: 'Fixture service', url: CUSTOM_DATA }],
  dataOpacity: 0.6,

  liveTraffic: {
    sources: [
      { kind: 'receiver', uri: '', enabled: false, refreshSeconds: 1 },
      { uri: 'https://adsb.lol', enabled: false, refreshSeconds: 10 },
      { uri: 'https://adsb.fi', enabled: false, refreshSeconds: 5 }
    ],
    hiddenTypes: ['heli'], labels: true, ground: false
  },
  vesselTraffic: {
    sources: [
      { kind: 'receiver', uri: '', enabled: false, refreshSeconds: 2 },
      { uri: 'https://aisstream.io', enabled: false }
    ],
    hiddenTypes: ['cargo'], labels: true, stationary: false
  },
  drones: { connection: 'ws', uri: '', enabled: false, labels: true, trails: false },

  placeLabels: { countries: false, cities: true, marine: false },
  magneticDeclination: { enabled: false },
  mgrsGrid: { enabled: false },
  latlonGrid: { enabled: true },
  gridLabels: 'center',
  autoColor: false,
  // Named in part on purpose: what a file does not say about the defaults is filled in from the app's own, so this
  // is the one fixture whose saved file follows a change to MB.defaultStyle (the others state them in full).
  defaults: {
    shape: { color: '#00b8d9', weight: 5, fillColor: '#00b8d9', fillOpacity: 0.4, fillPattern: 'grid', dash: 'dashed' },
    measure: { color: '#d81b60', weight: 2, fillColor: '#d81b60', fillOpacity: 0.3 }
  }
};
