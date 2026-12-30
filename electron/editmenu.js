/* GenGIS desktop app - the menu a right-click opens on text (electron/main.js shows it). A browser brings one of its
 * own; Electron brings none.
 *   in a box that is written in    Undo, Redo, Cut, Copy, Paste, Select all: each where it can be done now
 *   on text selected elsewhere     Copy
 *   anywhere else                  nothing
 */
// The menu's items (a template for Electron's Menu) for what was right-clicked: the 'context-menu' event's params.
function items(params) {
  const p = params || {}, can = p.editFlags || {};
  if (p.isEditable) {
    return [
      { role: 'undo', enabled: !!can.canUndo },
      { role: 'redo', enabled: !!can.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: !!can.canCut },
      { role: 'copy', enabled: !!can.canCopy },
      { role: 'paste', enabled: !!can.canPaste },
      { type: 'separator' },
      { role: 'selectAll', label: 'Select all', enabled: !!can.canSelectAll }
    ];
  }
  return String(p.selectionText || '').trim() ? [{ role: 'copy', enabled: !!can.canCopy }] : [];
}

module.exports = { items };
