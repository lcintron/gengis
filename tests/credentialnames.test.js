'use strict';
// Which parameters of an address, or of a WMS source, are taken for a credential (js/project.js): the names one goes
// by, and none that a map server is asked with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const MB = { deepClone: v => JSON.parse(JSON.stringify(v)) };
vm.runInContext(read('js/project.js'), vm.createContext({ window: { MB }, MB }), { filename: 'js/project.js' });

// Taken out of an address, and out of what a WMS server is asked with besides (both, or the rule is not one rule).
function secret(name) {
  const inUrl = MB.sanitizeUrl('https://w.example.com/wms?a=1&' + name + '=VALUE&z=2') === 'https://w.example.com/wms?a=1&' + name + '={key}&z=2';
  const [d] = MB.withoutCredentials({ tileProviders: [{ url: 'https://w.example.com/wms', wmsParams: { [name]: 'VALUE' } }] }).tileProviders;
  assert.equal(inUrl, !(name in d.wmsParams), name + ': the same in an address and among the parameters');
  return inUrl;
}

const SECRETS = ['key', 'api_key', 'access_token', 'token', 'auth', 'authorization', 'signature', 'sig', 'secret', 'password', 'pass', 'app_id', 'client_secret',
  'authkey', 'auth_token', 'id_token', 'map_key', 'mapkey', 'subscription-key', 'x-api-key', 'ticket', 'session', 'sessionid', 'pwd', 'passwd'];

test('a credential is known by its name, in any case and with "-", "_" or nothing between the words', () => {
  for (const name of SECRETS) {
    for (const as of [name, name.toUpperCase(), name.replace(/[-_]/g, ''), name.replace(/[-_]/g, '-'), name.replace(/[-_]/g, '_')]) assert.ok(secret(as), as);
  }
  for (const as of ['MapKey', 'map-key', 'subscriptionKey', 'X-Api-Key', 'session_id', 'map%5Fkey', 'auth%2Dkey',
    // with the indentation of a file that wraps its lines, around it or in it
    '      token', 'to    ken', 'token   ', '%20token', 'api_%20 key']) assert.ok(secret(as), as);
});

test('nothing a map server is asked with is taken for one, nor a name that only has one in it', () => {
  const harmless = [
    // WMS, with what its usual servers add to it
    'service', 'request', 'version', 'layers', 'styles', 'crs', 'srs', 'format', 'transparent', 'bgcolor', 'width', 'height', 'bbox', 'exceptions', 'time', 'elevation',
    'sld', 'sld_body', 'query_layers', 'info_format', 'feature_count', 'i', 'j', 'x', 'y', 'dim_run', 'map', 'map_resolution', 'dpi', 'format_options', 'tiled', 'tilesorigin', 'cql_filter', 'env',
    'featureid', 'filter', 'viewparams', 'buffer', 'angle', 'opacity', 'language', 'palette', 'colorscalerange',
    // WMTS and tiles
    'layer', 'style', 'tilematrixset', 'tilematrix', 'tilerow', 'tilecol', 'z', 'q', 's', 'r', 'size', 'scale', 'tilesize', 'lang', 'v', 'n', 'g', 'mkt', 'it', 'shading',
    // ArcGIS services
    'f', 'where', 'outFields', 'geometry', 'geometryType', 'inSR', 'outSR', 'spatialRel', 'returnGeometry', 'resultRecordCount', 'resultOffset', 'maxAllowableOffset', 'layerDefs', 'imageSR', 'bboxSR',
    // who asks, and on what terms: the server may need it, and it opens nothing by itself
    'user', 'username', 'login', 'license', ' map', 'la yers',
    // with one of the names in them, and not one
    'keyword', 'keywords', 'monkey', 'tokens', 'author', 'users', 'user_layer', 'signal', 'passes', 'sessions', 'mapkeys', 'keymap'];
  for (const name of harmless) for (const as of [name, name.toUpperCase()]) assert.ok(!secret(as), as);
});

test('of the names in the app\'s own addresses, only the ones its keys go under are', () => {
  const files = fs.readdirSync(path.join(ROOT, 'js'), { recursive: true }).map(f => 'js/' + String(f).replace(/\\/g, '/')).filter(f => f.endsWith('.js'));
  const names = new Set(files.flatMap(f => [...read(f).matchAll(/[?&]([A-Za-z0-9_.%-]+)=/g)].map(m => m[1])));
  assert.ok(names.size > 20, 'the addresses are found');
  const known = ['access_token', 'apiKey', 'api_key', 'apikey', 'key', 'token'];
  assert.deepEqual([...names].filter(secret).filter(n => !known.includes(n)), []);
});

test('the console\'s own list (js/offline.js) has every one of them', () => {
  const src = read('js/offline.js'), at = src.indexOf('const SECRET = '), end = src.indexOf('const SECRET_VALUE = ');
  const pattern = new Function(src.slice(at, end) + 'return SECRET;')();
  const whole = new RegExp('^(?:' + pattern + ')$', 'i');
  for (const name of SECRETS) for (const as of [name, name.replace(/[-_]/g, ''), name.toUpperCase()]) assert.ok(whole.test(as), as);
  for (const name of ['map', 'monkey', 'keyword', 'format', 'users', 'user', 'username', 'login', 'license']) assert.ok(!whole.test(name), name);
});

test('what the console is told hides an address wherever a line is broken in it, and never more slowly for it', () => {
  const src = read('js/offline.js'), at = src.indexOf('const SECRET = '), end = src.indexOf('// A turn handed back to the page');
  const why = new Function(src.slice(at, end) + 'return why;')();
  const say = message => why({ name: 'E', message });
  // (each half of the secret is looked for: a break may be in the middle of it)
  const shown = text => /SEC|RET/.test(text);
  for (const address of ['https://a.example/t?a=1&token=SECRET', 'https://a.example/SECRET/1', '//a.example/SECRET', 'data:text/plain;base64,SECRET', 'localhost/t/SECRET/1',
    'localhost:8080/SECRET', 'tiles:8080/SECRET/1', 'a.example/SECRET/1', '[2001:db8::1]/SECRET/1', 'me:SECRET@gateway', '?a=1&api_key=SECRET', 'a=1&api_key=SECRET', 'password=SECRET', 'www.SECRET.example']) {
    for (const before of ['', 'Refused by ', 'Refused https://a.example/b then ']) assert.ok(!shown(say(before + address)), before + address);
    for (const gap of ['\n', '\r\n\t', '\n    ']) {
      // on a line of its own
      for (const before of ['Refused by', 'Refused https://a.example/b then']) assert.ok(!shown(say(before + gap + address + gap + 'and no more')), JSON.stringify(before + gap + address));
      // and broken in the middle, wherever it is known by more than the word it starts with
      if (/^(data:|localhost|www)/.test(address)) continue;
      for (let i = 1; i < address.length; i++) {
        const message = 'Refused ' + address.slice(0, i) + gap + address.slice(i) + ' today';
        assert.ok(!shown(say(message)), JSON.stringify(message) + ' -> ' + say(message));
      }
    }
  }
  assert.equal(say('the first line\n    and the second'), 'E: the first line\n    and the second');

  const t0 = Date.now();
  for (const long of ['\n'.repeat(1e6), ('\n' + ' '.repeat(50)).repeat(20000), 'key=\n'.repeat(2e5), 'a\n'.repeat(5e5) + 'token=SECRET', ' '.repeat(1e6)]) {
    say(long); say(long.slice(0, 990));
    MB.sanitizeUrl('https://a.example/?' + long + '&token' + long + '=SECRET');
  }
  assert.ok(Date.now() - t0 < 2000, (Date.now() - t0) + ' ms');
});
