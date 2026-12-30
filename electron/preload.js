/* GenGIS desktop app - the page's only door to the disk: a few project-file operations (electron/files.js decides
 * and checks every path), receive-only MAVLink links for live drones (electron/mavlink.js), and the TAK link
 * (electron/tak.js). Runs sandboxed: only contextBridge and ipcRenderer are used. */
const { contextBridge, ipcRenderer } = require('electron');

// Only the app's own page gets it (the main process also refuses requests from anything else).
if (location.protocol === 'file:' && /\/index\.html$/i.test(location.pathname)) contextBridge.exposeInMainWorld('gengisDesktop', {
  titleBar: process.platform === 'darwin' ? 'mac' : 'overlay', // where the window buttons are (electron/main.js)
  folder: () => ipcRenderer.invoke('files:folder'),
  chooseFolder: () => ipcRenderer.invoke('files:choose-folder'),
  write: (id, name, json) => ipcRenderer.invoke('files:write', { id, name, json }),
  writeSync: (id, name, json) => ipcRenderer.sendSync('files:write-sync', { id, name, json }),
  saveAs: (id, name, json) => ipcRenderer.invoke('files:save-as', { id, name, json }),
  open: () => ipcRenderer.invoke('files:open'),
  read: file => ipcRenderer.invoke('files:read', file),
  openPath: file => ipcRenderer.invoke('files:open-path', file), // a project file the system or a link (agreed to) named
  fetchUrl: url => ipcRenderer.invoke('files:fetch-url', url),   // a project on the web, from a link (agreed to)
  adopt: (id, file) => ipcRenderer.invoke('files:adopt', { id, file }),
  recent: () => ipcRenderer.invoke('files:recent'),
  fileOf: id => ipcRenderer.invoke('files:file-of', id),
  reveal: file => ipcRenderer.invoke('files:reveal', file),
  // the window's own full screen (F11, the View menu), which the page cannot see otherwise
  onFullScreen: fn => ipcRenderer.on('app:fullscreen', (e, on) => fn(!!on)),
  leaveFullScreen: () => ipcRenderer.send('app:leave-fullscreen'),
  // a gengis:// link opened while the app runs (electron/links.js): its parameters, as the address would carry them
  onLink: fn => ipcRenderer.on('app:link', (e, q) => fn(q && typeof q === 'object' ? q : {})),
  // cloud sync: sign-in runs in the user's browser and the refresh tokens stay in the main process (cloudauth.js),
  // which also makes the cloud requests (to the cloud's own hosts only)
  cloud: {
    providers: ipcRenderer.sendSync('cloud:providers'),
    signIn: (provider, hint) => ipcRenderer.invoke('cloud:signin', { provider, hint }),
    token: accountId => ipcRenderer.invoke('cloud:token', { accountId }),
    signOut: accountId => ipcRenderer.invoke('cloud:signout', { accountId }),
    fetch: (url, method, headers, body) => ipcRenderer.invoke('cloud:fetch', { url, method, headers, body })
  },
  // live drones: a TCP or UDP link the page cannot open itself; bytes only come in
  mavlink: {
    open: (token, kind, host, port) => ipcRenderer.invoke('mavlink:open', { token, kind, host, port }),
    close: token => ipcRenderer.send('mavlink:close', token),
    onData: fn => ipcRenderer.on('mavlink:data', (e, token, bytes) => fn(token, bytes)),
    onStatus: fn => ipcRenderer.on('mavlink:status', (e, token, st) => fn(token, st))
  },
  // the live TAK link: the certificates, the socket and every event written on it stay in the main process
  // (electron/tak.js); the page sends what to put in an event, never XML, and never sees a certificate file
  tak: {
    available: true,
    state: () => ipcRenderer.invoke('tak:state'),
    importPackage: () => ipcRenderer.invoke('tak:import'),
    pickCert: kind => ipcRenderer.invoke('tak:pick-cert', { kind }),
    unlockCert: (kind, password) => ipcRenderer.invoke('tak:unlock-cert', { kind, password }),
    forget: () => ipcRenderer.invoke('tak:forget'),
    connect: (token, host, port) => ipcRenderer.invoke('tak:connect', { token, host, port }),
    disconnect: token => ipcRenderer.invoke('tak:disconnect', token),
    confirmPin: (host, port) => ipcRenderer.invoke('tak:confirm-pin', { host, port }),
    send: (token, wire) => ipcRenderer.invoke('tak:send', { token, wire }),
    ping: (token, on) => ipcRenderer.invoke('tak:ping', { token, on }),
    onEvents: fn => ipcRenderer.on('tak:events', (e, token, events, dropped) => fn(token, events, dropped)),
    onStatus: fn => ipcRenderer.on('tak:status', (e, token, st) => fn(token, st))
  },
  // closing the window: the page saves what is pending, then says so
  onFlush: fn => ipcRenderer.on('app:flush', () => Promise.resolve().then(fn).catch(() => {}).then(() => ipcRenderer.send('app:flushed')))
});
