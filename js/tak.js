/* GenGIS - live TAK: contacts, markers and shapes from a TAK server, and what this device sends to it
 * - the link itself is opened by native code (electron/tak.js, TakPlugin.java) over TLS with the user's certificate;
 *   a web page cannot open it, so the browser version keeps the file side only (js/cot.js)
 * - read first: nothing leaves this device until an object is sent, or "Send my position" is switched on
 *
 * API: MB.tak - filled in by the TAK package; every hook in the app (js/app.js, js/datalayers.js, js/ui.js,
 *   js/contextmenu.js) checks for the function it calls, so the app runs without them.
 */
window.MB = window.MB || {};
