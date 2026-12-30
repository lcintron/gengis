'use strict';
// Map sources from a file that wraps its lines (js/mapsources.js): the address is read as the browser reads it, and a
// source an earlier version took with the breaks in it is the same one. (In a real browser: tests/e2e/credentials.spec.js.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const plain = v => JSON.parse(JSON.stringify(v));
// As much of Leaflet as the file reaches for: the options a parameter may not take the name of, and layers to extend.
const LEAFLET = { TileLayer: { extend: o => o, WMS: { prototype: { options: { attribution: '', crs: null, tileSize: 256 } } } } };

// As much of an XML reader as these files need: elements with elements or a text in them, and no attributes.
function parse(xml) {
  const root = { localName: '', children: [], textContent: '' }, open = [root];
  for (const [, close, name, text] of xml.matchAll(/<(\/?)(\w+)>([^<]*)/g)) {
    if (close) { open.pop(); continue; }
    const el = { localName: name, children: [], textContent: text.replace(/&amp;/g, '&') };
    open[open.length - 1].children.push(el); open.push(el);
  }
  return { querySelector: () => null, documentElement: root.children[0] };
}
function app(providers) {
  let ids = 0;
  const MB = { escapeHtml: s => String(s), uid: () => 'u' + (++ids), saveSettings() {}, toast() {}, state: { basemap: 'osm' }, settings: { providers: providers || [] } };
  const ctx = vm.createContext({ window: { MB }, MB, L: LEAFLET, DOMParser: class { parseFromString(xml) { return parse(xml); } } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/mapsources.js'), 'utf8'), ctx, { filename: 'js/mapsources.js' });
  MB.mapSources.summary = () => {};
  MB.take = xml => MB.mapSources.importFiles([{ name: 'a.xml', size: xml.length, text: async () => xml }]);
  return MB;
}
const tiles = url => `<customMapSource><name>T</name><url>${url}</url></customMapSource>`;
const wms = (url, extra) => `<customWmsMapSource><name>W</name><layers>roads</layers><url>${url}</url><aditionalparameters>${extra || ''}</aditionalparameters></customWmsMapSource>`;

test('an address wrapped over lines is taken without the breaks: tiles, blended layers, WMS and what it is asked with', () => {
  const read = xml => plain(app().mapSources.parseSource(xml));
  const url = 'https://t.example.com/{z}/{x}/{y}.png?key={key}', broken = '\n\thttps://t.exam\nple.com/{$\nz}/{$x}/\r\n\t{$y}.png?key=API_KEY\n_HERE\n';
  const one = read(tiles(broken));
  assert.equal(one.p.url, url);
  assert.equal(one.keyed, true, 'and it asks for its key');
  assert.deepEqual(read('<customMultiLayerMapSource><name>M</name><layers>' + tiles(broken) + tiles(broken) + '</layers></customMultiLayerMapSource>').p.sublayers.map(s => s.url), [url, url]);

  const { p } = read(wms('https://w.example.com/wms?map=a&amp;\nSERVICE=WMS&amp;REQ\nUEST=GetMap', '\n&amp;to\nken=T\n&amp;MAP=/maps/\nroads.map\n&amp;TITLE=two words'));
  assert.equal(p.url, 'https://w.example.com/wms?map=a', 'with none of WMS\'s own parameters left in it');
  assert.deepEqual(p.wmsParams, { token: 'T', MAP: '/maps/roads.map', TITLE: 'two words' });
});

test('the indentation of the lines goes with the breaks, and a space within a line is kept', () => {
  const read = xml => plain(app().mapSources.parseSource(xml)).p;
  assert.equal(read(tiles('\n      https://t.example.com/{$z}/{$x}/\n     {$y}.png?a=b c&amp;\r\n\t  k=1\n   ')).url, 'https://t.example.com/{z}/{x}/{y}.png?a=b c&k=1');
  const p = read(wms('https://w.example.com/\n      wms?map=a&amp;\n      SERVICE=WMS', '\n      &amp;to\n    ken=T\n      &amp;MAP=/maps/\n      roads.map\n      &amp;TITLE=two words\n    '));
  assert.equal(p.url, 'https://w.example.com/wms?map=a');
  assert.deepEqual(p.wmsParams, { token: 'T', MAP: '/maps/roads.map', TITLE: 'two words' });
  const t0 = Date.now();
  for (const long of ['\n'.repeat(9e5), ('\n' + ' '.repeat(50)).repeat(17000), ' '.repeat(9e5)]) read(tiles('https://t.example.com/{$z}/{$x}/{$y}?a=' + long + '1'));
  assert.ok(Date.now() - t0 < 2000, (Date.now() - t0) + ' ms');
});

test('a source an earlier version took with the breaks in it is updated by the same file, not added again', async () => {
  const xyz = { id: 'x', key: 'K', type: 'xyz', url: 'https://t.example.com/\n{z}/{x}/{y}.png' };
  let MB = app([xyz]);
  const r = await MB.take(tiles('https://t.example.com/\n{$z}/{$x}/{$y}.png'));
  assert.deepEqual([r.added, r.updated], [0, 1]);
  assert.deepEqual([MB.settings.providers.length, xyz.id, xyz.key, xyz.url], [1, 'x', 'K', 'https://t.example.com/{z}/{x}/{y}.png']);

  // a WMS one keeps its address: its offline tiles are named by it
  const stored = 'https://w.example.com/wms?map=a&\nSERVICE=WMS', was = { id: 'w', key: '', type: 'wms', layers: 'roads', url: stored };
  MB = app([was]);
  await MB.take(wms(stored.replace('&', '&amp;')));
  assert.deepEqual([MB.settings.providers.length, was.id, was.url], [1, 'w', stored]);

  // with the indentation in its address too, or only that (as a project brought it here): found, and put right
  const url = 'https://t.example.com/{$z}/{$x}/\n     {$y}.png';
  for (const left of ['\n     ', '     ']) {
    const old = { id: 'x', key: 'K', type: 'xyz', url: 'https://t.example.com/{z}/{x}/' + left + '{y}.png' };
    const map = { id: 'w', key: '', type: 'wms', layers: 'roads', url: 'https://w.example.com/' + left + 'wms?map=a&' + left + 'SERVICE=WMS' };
    MB = app([old, map]);
    await MB.take(tiles(url));
    await MB.take(wms('https://w.example.com/\n     wms?map=a&amp;\n     SERVICE=WMS'));
    assert.deepEqual(MB.settings.providers.map(p => [p.id, p.url]), [['x', 'https://t.example.com/{z}/{x}/{y}.png'], ['w', 'https://w.example.com/wms?map=a']]);
  }

  // and one with no breaks is told apart as it always was
  MB = app([{ id: 'w', key: '', type: 'wms', layers: 'roads', url: 'https://w.example.com/wms?map=a&SERVICE=WMS' }]);
  await MB.take(wms('https://w.example.com/wms?map=a'));
  assert.equal(MB.settings.providers.length, 2);
});
