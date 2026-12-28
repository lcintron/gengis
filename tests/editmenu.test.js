'use strict';
// The desktop app's right-click menu on text (electron/editmenu.js): which items it has for what was right-clicked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { items } = require(path.join(ROOT, 'electron', 'editmenu.js'));

const ALL = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
const FLAG = { undo: 'canUndo', redo: 'canRedo', cut: 'canCut', copy: 'canCopy', paste: 'canPaste', selectAll: 'canSelectAll' };
const roles = list => list.filter(i => i.role).map(i => i.role);

test('in a box that is written in: the six editing items, whatever is selected', () => {
  for (const selectionText of ['', 'some words']) {
    const list = items({ isEditable: true, selectionText, editFlags: ALL });
    assert.deepEqual(roles(list), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
    assert.ok(list.every(i => i.role ? i.enabled === true : i.type === 'separator'));
  }
});

test('each item is enabled by its own flag, and by nothing else', () => {
  for (const role of Object.keys(FLAG)) {
    const list = items({ isEditable: true, editFlags: { [FLAG[role]]: true } });
    assert.deepEqual(list.filter(i => i.enabled).map(i => i.role), [role]);
  }
  assert.deepEqual(items({ isEditable: true }).filter(i => i.enabled), [], 'no flags: nothing can be done');
});

test('text selected where nothing is written: Copy alone', () => {
  assert.deepEqual(items({ isEditable: false, selectionText: 'some words', editFlags: ALL }), [{ role: 'copy', enabled: true }]);
});

test('anywhere else: no menu', () => {
  assert.deepEqual(items({ isEditable: false, selectionText: '', editFlags: ALL }), []);
  assert.deepEqual(items({ isEditable: false, selectionText: ' \n', editFlags: ALL }), [], 'blank space is no selection');
  assert.deepEqual(items(undefined), []);
});

test('a misspelled word adds nothing, and there is no way into the developer tools', () => {
  const list = items({ isEditable: true, editFlags: ALL, misspelledWord: 'teh', dictionarySuggestions: ['the'] });
  assert.equal(list.length, 8);
  assert.ok(!/the|inspect|devtools/i.test(JSON.stringify(list)));
});

test('the window shows it, and shows nothing where there are no items', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /webContents\.on\('context-menu', \(e, params\) => \{\s*const items = editmenu\.items\(params\);\s*if \(items\.length\) Menu\.buildFromTemplate\(items\)\.popup\(/);
});
