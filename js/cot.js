/* GenGIS - Cursor on Target (CoT): TAK events and data packages, read and written here
 * - the file side of TAK, in every version of the app: .cot files and .zip data packages become objects in a layer,
 *   and the project's objects go out as a data package
 * - pure functions over text and bytes (no map, no network): the live link (js/tak.js) reads and writes its events
 *   through the same mapping
 *
 * API: MB.cot - filled in by the CoT package; the app's hooks (js/ui.js) call openFiles, exportPackage and
 *   sortPackages only when they are there, so the app runs without them.
 */
window.MB = window.MB || {};
