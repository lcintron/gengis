// A map source imported with a credential in it, in a real browser: every copy of the project that is written is
// without it, and the map here goes on using it. (Run with: npm run e2e)
'use strict';
const { test, expect } = require('@playwright/test');

const XML = `<?xml version="1.0" encoding="UTF-8"?><customWmsMapSource><name>Ours</name><minZoom>0</minZoom><maxZoom>19</maxZoom><tileType>PNG</tileType>
  <version>1.1.1</version><layers>roads</layers><url>https://wms.example.com/wms?api_key=SECRET-A</url><coordinatesystem>EPSG:3857</coordinatesystem>
  <aditionalparameters>&amp;token=SECRET-B&amp;authkey=SECRET-C&amp;MAP=roads.map</aditionalparameters></customWmsMapSource>`;

// The app, ready to save, with every request to the source noted. Nothing outside the app is really asked.
async function start(page) {
  const asked = [], said = [];
  page.on('console', m => said.push(m.text()));
  await page.route(url => !/^https?:\/\/localhost(:\d+)?\//.test(url.href), route => {
    if (/^https:\/\/wms\.example\.com\//.test(route.request().url())) asked.push(new URL(route.request().url()).searchParams);
    return route.abort();
  });
  await page.goto('/');
  await ready(page);
  return { asked, said };
}
const ready = page => page.waitForFunction(() => window.MB && MB.projects && MB.projects.ready && MB.projects.owns());
const flush = page => page.evaluate(async () => { for (let i = 0; i < 100 && !(await MB.projects.flush()); i++) await new Promise(r => setTimeout(r, 50)); });
const inUse = page => page.evaluate(() => { const p = MB.getProvider(MB.state.basemap.slice(7)); return p && { url: p.url, wmsParams: p.wmsParams }; });
const SOURCE = { url: 'https://wms.example.com/wms?api_key=SECRET-A', wmsParams: { token: 'SECRET-B', authkey: 'SECRET-C', MAP: 'roads.map' } };

// What this browser holds of its projects: the autosave, the saved projects and their earlier copies.
const kept = page => page.evaluate(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('gengis-projects'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = name => new Promise((res, rej) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out = { autosave: Object.keys(localStorage).filter(k => /project|autosave/i.test(k)).map(k => localStorage.getItem(k)).join('\n'), projects: JSON.stringify(await all('projects')), copies: JSON.stringify(await all('snapshots')) };
  db.close();
  return out;
});

async function importSource(page) {
  await page.evaluate(async xml => {
    MB.state.projectName = 'Roads';
    MB.emit('project');
    await MB.mapSources.importFiles([new File([xml], 'ours.xml')]);
    MB.setBasemap('custom:' + MB.settings.providers[0].id);
  }, XML);
  expect(await inUse(page)).toEqual(SOURCE);
}

test('a credential of a map source is in none of the copies kept or saved, and the map goes on using it', async ({ page }) => {
  const { asked, said } = await start(page);
  await importSource(page);
  await flush(page);
  const written = async (...where) => {
    const here = await kept(page);
    for (const what of where) {
      expect(here[what], what).not.toContain('SECRET');
      expect(here[what], what).toContain('roads.map'); // (the source is in it, with what is harmless)
    }
  };
  await written('autosave', 'projects');

  // saved to a file, as Chrome and Edge do: a file of the browser's own stands in for the one a user would pick
  const file = await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('roads.gengis', { create: true });
    window.showSaveFilePicker = async () => handle;
    await MB.saveToFile();
    return (await handle.getFile()).text();
  });
  expect(file).not.toContain('SECRET');
  expect(JSON.parse(file).tileProviders).toHaveLength(1);

  // closed and opened again: the same map, still asked for with both
  asked.length = 0;
  await page.reload();
  await ready(page);
  expect(await inUse(page)).toEqual(SOURCE);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.every(q => q.get('api_key') === 'SECRET-A' && q.get('token') === 'SECRET-B' && q.get('authkey') === 'SECRET-C')).toBe(true);
  // and from its file
  await page.evaluate(text => MB.openText(text, 'roads.gengis'), file);
  expect(await inUse(page)).toEqual(SOURCE);
  expect(await page.evaluate(() => MB.settings.providers.length)).toBe(1);
  await written('copies'); // (opening a file keeps what was saved here as an earlier copy)
  expect(said.join('\n')).not.toContain('SECRET');
});

test('on another device the map is asked for without it, and the project opens all the same', async ({ page, browser }) => {
  await start(page);
  await importSource(page);
  const text = await page.evaluate(() => JSON.stringify(MB.serializeProject()));

  const there = await (await browser.newContext({ baseURL: test.info().project.use.baseURL, serviceWorkers: 'block' })).newPage();
  const { asked } = await start(there);
  await there.evaluate(t => MB.openText(t, 'roads.gengis'), text);
  await expect(there.locator('#projectName')).toHaveValue('Roads');
  await expect(there.locator('#mb-toast')).toHaveText('Project loaded');
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.every(q => !q.get('api_key') && !q.has('token') && !q.has('authkey') && q.get('MAP') === 'roads.map')).toBe(true);

  await there.context().close();
});

test('a project an earlier version saved with it opens with its map, and is kept without it from then on', async ({ page }) => {
  const { asked } = await start(page);
  await importSource(page);
  await page.evaluate(async () => {
    const p = MB.serializeProject();
    p.id = 'older'; Object.assign(p.tileProviders[0].wmsParams, { token: 'SECRET-B', authkey: 'SECRET-C' });
    MB.settings.providers = []; MB.saveSettings(); // (this device does not know the source by itself)
    MB.setBasemap('osm');
    await MB.projects.putSaved(p);
    await MB.projects.open('older');
  });
  asked.length = 0;
  expect((await inUse(page)).wmsParams).toEqual(SOURCE.wmsParams);
  await page.evaluate(() => MB.map.setZoom(MB.map.getZoom() + 1));
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.every(q => q.get('token') === 'SECRET-B')).toBe(true);
  await flush(page);
  const here = await kept(page);
  expect(here.autosave).not.toContain('SECRET');
  expect(here.projects).not.toContain('SECRET');
});

// A file that wraps its lines: the browser drops the breaks from an address, so the map works here - and has to on the
// other device as well, with nothing of the key whose name is broken in two in what goes there.
test('a map source whose address is wrapped over lines draws here and on another device, without its key there', async ({ page, browser }) => {
  const xml = XML.replace('https://wms.example.com/wms?api_key=SECRET-A', '\n    https://wms.exam\n    ple.com/\n\twms?api\n    _key=SECRET-A\n').replace('&amp;token', '\n    &amp;to\n    ken');
  const { asked, said } = await start(page);
  await page.evaluate(async t => {
    await MB.mapSources.importFiles([new File([t], 'ours.xml')]);
    MB.setBasemap('custom:' + MB.settings.providers[0].id);
  }, xml);
  expect(await inUse(page)).toEqual(SOURCE);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.every(q => q.get('api_key') === 'SECRET-A' && q.get('token') === 'SECRET-B')).toBe(true);
  // as an earlier version kept it, breaks and all
  const text = await page.evaluate(() => {
    const p = MB.settings.providers[0];
    p.url = 'https://wms.exam\nple.com/\n\twms?api\n_key=SECRET-A';
    return JSON.stringify(MB.serializeProject());
  });
  expect(text).not.toContain('SECRET');
  expect(said.join('\n')).not.toContain('SECRET');

  const there = await (await browser.newContext({ baseURL: test.info().project.use.baseURL, serviceWorkers: 'block' })).newPage();
  const other = await start(there);
  await there.evaluate(t => MB.openText(t, 'roads.gengis'), text);
  expect((await inUse(there)).url).toBe('https://wms.example.com/wms?api_key={key}');
  await expect.poll(() => other.asked.length).toBeGreaterThan(0);
  expect(other.asked.every(q => q.get('MAP') === 'roads.map' && !q.get('api_key'))).toBe(true);
  expect(JSON.parse(await there.evaluate(() => JSON.stringify(MB.serializeProject()))).tileProviders, 'and a save there keeps the map').toHaveLength(1);
  await there.context().close();
});
