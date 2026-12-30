# [GenGIS (G²)](https://g2.luiscintron.com)

![GenGIS](branding/png/gengis-banner-1200x300.png)

[![GenGIS Live](https://img.shields.io/badge/Live-g2.luiscintron.com-success?style=for-the-badge&logo=githubpages&logoColor=white)](https://g2.luiscintron.com)
[![Latest release](https://img.shields.io/github/v/release/lcintron/gengis?style=for-the-badge&logo=github&label=Release)](https://github.com/lcintron/gengis/releases/latest)
[![MapLibre](https://img.shields.io/badge/MapLibre%20GL%20JS-5.24-295DAA?style=for-the-badge&logo=maplibre&logoColor=white)](https://maplibre.org/)
[![PWA and Electron](https://img.shields.io/badge/PWA%20%2B%20Electron-Web%20%26%20Native-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://github.com/lcintron/gengis/releases/latest)

Offline-first geospatial intelligence app: map, measure and annotate, overlay live or static data, and export your maps. Use built-in map services or bring your own, including ATAK/MOBAC map sources. On the web or as a native app (desktop and Android), with OneDrive and Google Drive sync.

**Use it now** at [g2.luiscintron.com](https://g2.luiscintron.com) (installable, works offline), or get the native app for [Windows, macOS or Linux](https://github.com/lcintron/gengis/releases/latest) or [Android](#android-app). No account or API key needed.

**On macOS:** one download covers Apple Silicon and Intel Macs (a universal app), but it is not notarized by Apple yet, so macOS blocks it the first time: open it once, then choose **System Settings → Privacy & Security → Open Anyway** (macOS 14 and earlier: right-click the app → **Open**). In Terminal, `xattr -dr com.apple.quarantine /Applications/GenGIS.app` does the same.

![GenGIS on the desktop: Tampa Bay with airspace and LAANC ceilings](docs/screenshots/desktop-map.jpg)

<p align="center">
  <img src="docs/screenshots/mobile-map.jpg" width="250" alt="GenGIS on a phone">
  <img src="docs/screenshots/mobile-menu.jpg" width="250" alt="The phone menu: units, base map and project">
  <img src="docs/screenshots/mobile-data.jpg" width="250" alt="Data sources on a phone">
</p>

## Features

**Map and annotate**
- Draw markers, text, lines, polygons, circles and preset shapes, with snapping, labels, colors, fill patterns and fonts.
- Place pictures and SVGs, or any of 1,600+ [Lucide](https://lucide.dev) icons as a marker you can color, size, outline and turn.
- Draw freehand with a stylus (its eraser end erases), or Shift + drag with a mouse.
- Move, resize, join and duplicate objects; copy a style onto others.
- Organize your work in layers and groups, with show/hide, lock and undo/redo.
- Give objects attributes (an ID, a status, a note): edit them in Properties or in a layer's attribute table; they travel in GeoJSON.

**Measure and locate**
- Distances and areas in metric, imperial or nautical units.
- Latitude/longitude and MGRS grids; coordinates in decimal degrees, DM or DMS.
- Search addresses, places, coordinates and MGRS references, or find points of interest.
- Your location, with the direction the device points. The map follows it until you move the map; a button brings it back. Another drops a pin where you are, in one press.
- Magnetic declination from the World Magnetic Model.
- A clock on the map (Settings → Interface, off by default): local time in your zone or one you choose, UTC, or both.

**Overlay data**
- **Your own files**: KML and KMZ (Google Earth), GeoJSON, and shapefiles (the `.shp` with its `.dbf`, `.prj` and `.cpg`, or a `.zip` of them) as layers, from Data → File imports, or by dropping KML, KMZ, shapefiles and zips on the map (a dropped `.geojson` opens as objects of the project instead: use Data → File imports for a layer). Their own colors are kept; click a feature for its attributes. Shapefiles in UTM, state plane (transverse Mercator or Lambert), Albers or Web Mercator are placed from their `.prj`. Each layer has GIS-style settings: what its popup shows (fields, order, display names), labels on the map from a field or a template like `{NAME} ({HEIGHT} m)`, and symbols (one color, by category, or graduated on a number field; icons for points). Edit values in Properties or the layer's attribute table; export back to GeoJSON or KML. Kept on your device until you remove them; *Copy into the project* turns one into objects you can edit, with their attributes, icons and labels.
- **FAA data**, live for the area in view: airspace classes, special use airspace, LAANC ceilings, TFRs, airports and more. Click anywhere to see everything under that point.
- **Any public ArcGIS layer**, plus borders and place names.
- **Live air traffic (ADS-B)** from your own receiver or the adsb.fi and adsb.lol networks.
- **Live vessel traffic (AIS)** from your own AIS-catcher or aisstream.io.
- **Live drones (MAVLink)** from a [mavp2p](https://github.com/bluenviron/mavp2p) server: every vehicle and ground station it relays, with telemetry you can pin beside each vehicle. Read only: GenGIS never sends a vehicle a command.
- **Flight logs**: ArduPilot (`.bin`, `.tlog`), PX4 (`.ulg`) and Betaflight blackbox (`.bbl`, `.bfl`) logs as tracks colored by speed, altitude or flight mode, played back together on a time bar. Read on your device; a log without GPS positions is flagged.
- **TAK**: CoT files and data packages both ways in every version, and live contacts, markers and shapes from your own TAK server in the desktop and Android apps. Nothing is sent until you send it. See [TAK](#tak).

**Base maps**
- Esri World Imagery, OpenStreetMap, OpenTopoMap and CyclOSM built in, and CARTO with a free key.
- Add your own XYZ or WMS sources, or import MOBAC map sources (as used by ATAK, such as the [ATAK-Maps](https://github.com/joshuafuller/ATAK-Maps) set).
- Download tiles and data for an area to use offline.

**Projects and sharing**
- Projects save automatically as you work, with recent projects and earlier copies to restore.
- Save and open `.gengis` project files (older `.gengis.json` files open too); import and export GeoJSON. In the desktop app, double-click a `.gengis` file to open it.
- Export the map as PNG, JPEG or PDF, at up to 4× resolution.
- **Cloud sync** to your own OneDrive (personal or Microsoft 365) or Google Drive. Files go straight between your device and your account, with no GenGIS server in between. A project edited in two places is never overwritten: you choose which version to keep. The Cloud sync dialog lists every project in your cloud folder: open any of them, or delete one from the cloud (it goes to OneDrive's recycle bin or Google Drive's trash, and copies on your devices are kept), and deleting a synced project from Recent projects deletes it everywhere. See the [privacy policy](https://g2.luiscintron.com/privacy.html).
- Presenter mode, and casting to a TV.

Informational only: not for navigation or flight authorization.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| V / G / K | Select / Move / Scale and rotate (drag the round handle; Shift: 15° steps) |
| M / T / L / P / R / C / S | Marker / Text / Line / Polygon (its button: preset shapes) / Rectangle (again: its next mode) / Circle / Image |
| N | Freehand annotation |
| I | Icons |
| D / A | Measure distance / area (Enter finishes) |
| F | Presenter mode |
| / | Search (also Ctrl/Cmd + F in the desktop app) |
| Esc / Delete or Backspace | Cancel or deselect / delete |
| Ctrl/Cmd + Z / Y / D / S | Undo / redo / duplicate / save |

## Connecting live data

Browsers only read another server's data when that server allows it (CORS), and an HTTPS page can't load plain `http://` data. The native app (desktop or Android) has neither limit.

| Source | Native app | Web app over `http://` | Web app over HTTPS |
| --- | --- | --- | --- |
| dump1090-fa, tar1090 (send CORS headers) | yes | yes | only on `localhost` or over HTTPS |
| Other dump1090 builds | yes | no | no |
| adsb.fi, adsb.lol | yes | no | no |
| AIS-catcher (web viewer on, `-N 8100`) | yes | yes | only on `localhost` or over HTTPS |
| aisstream.io (free API key) | desktop only | no | no |

**MAVLink:** the desktop app connects to mavp2p directly over TCP or UDP. A web page can't, so the web app connects through a WebSocket bridge.

| Connect | mavp2p endpoint | Address in GenGIS | Works in |
| --- | --- | --- | --- |
| TCP | `tcps:0.0.0.0:5760` | `192.168.1.20` | desktop app |
| UDP | `udps:0.0.0.0:14550` | `192.168.1.20` | desktop app |
| UDP, listen here | `udpc:<this computer>:14550` | `14550` | desktop app |
| WebSocket | `tcps:0.0.0.0:5760` + `websockify 5761 localhost:5760` | `192.168.1.20:5761` | desktop app; Android app with `wss://`; web app over `http://`, on `localhost` or with `wss://` |

For example: `mavp2p serial:/dev/ttyUSB0:57600 tcps:0.0.0.0:5760`.

## TAK

GenGIS exchanges Cursor on Target (CoT) with ATAK, WinTAK and iTAK, and connects to your own TAK server.

| What | Where |
| --- | --- |
| `.cot` events and data packages (`.zip`), both ways | web app, desktop app, Android app |
| A live connection to a TAK server (TLS, port 8089) | desktop app, Android app |

- **Files**: drop a `.cot` or a data package on the map, or use **Data → TAK → Import TAK file**. Its markers, lines, polygons, rectangles and circles become one layer of objects, in one undo step. **Project → Export TAK data package** writes the project's objects back out.
- **Live**: **Data → TAK → Import connection package** reads the package your TAK administrator gives you (a `config.pref` with the certificates beside it), or pick the client `.p12` and the server CA yourself under **Certificate**. Then tick **TAK server**. Contacts, markers and shapes appear on the map: click one for its details, or copy it into the project. A web page cannot open a TLS socket, so live TAK needs the desktop or Android app.
- The certificate and its password are picked and read by the app, never by the page, and are kept encrypted on your device. They are never saved in a project or sent to cloud sync. See the [privacy policy](https://g2.luiscintron.com/privacy.html).
- A TAK server's certificate usually carries one name, so connecting by IP address asks you once to **Check certificate**: compare the SHA-256 fingerprint with the one your administrator gives you. The chain must still lead to your CA, and a certificate that changes later stops the connection.
- **Nothing is sent until you send it**, apart from the *Keep-alive ping* while that is on: *Send to TAK* on an object (Properties, or its right-click menu), or the *Send my position* and *Publish drones (MAVLink)* switches, all three off by default and each device's own choice. While *Send my position* or *Publish drones* is on, the block and its status line say so, and say whether it is really going out. Your position and the drones go out under an id of 16 random characters made at the first send and kept on this device; *Forget* deletes it and the next send makes a new one. What each message holds is listed in the [privacy policy](https://g2.luiscintron.com/privacy.html).
- **Without a server**: `npm run tak:fake` starts a test server on this computer, writes a connection package into a temp folder and prints its path, then shows a few moving contacts, a marker, a polygon and a circle. It contacts nothing outside this machine.

## Links

Open the web app at a place: `?q=Eiffel+Tower`, `?lat=48.858&lon=2.294&zoom=16`, `?center=48.858,2.294` or `?poi=cafe`.

The installed desktop app opens `gengis://` links in the window already open:

| Link | Opens |
| --- | --- |
| `gengis://open?q=Eiffel%20Tower`, `gengis://open?center=48.858,2.294&zoom=16` | A place (the same parameters as the web app) |
| `gengis://C:/Maps/Trip.gengis`, `gengis:///home/me/Trip.gengis` | A project file on your computer (`.gengis` or `.gengis.json`) |
| `gengis://https://example.com/Trip.gengis` | A project on the web |

GenGIS asks before opening a file or web project from a link. A project opened from the web is kept in your projects folder, like any other. Links can't name network shares (`\\server\…`).

## Android app

GenGIS is also a native Android app (package `com.luiscintron.gengis`). It reads what a web page can't: the adsb.fi and adsb.lol networks, aircraft look-ups, and receivers on your network over plain HTTP. Saving a project or exporting a map opens Android's share sheet, and the back button closes dialogs and panels first. Cloud sync stays signed in: OneDrive signs in in a browser tab, Google Drive with the phone's own Google account.

Not in the Android app yet: the aisstream.io stream, MAVLink over TCP or UDP (a WebSocket bridge works over `wss://`).

## Data sources and fair use

| Data | Source |
| --- | --- |
| Map tiles | Each provider's own terms (attribution shown on the map) |
| Search and points of interest | [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) and the [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API) |
| FAA data | [FAA UAS Data Delivery System](https://udds-faa.opendata.arcgis.com/) |
| Borders | [Esri Living Atlas](https://livingatlas.arcgis.com/) |
| Place names | [Natural Earth](https://www.naturalearthdata.com/) (public domain) |
| Elevation | [Mapterhorn](https://mapterhorn.com/attribution) (open data) or [AWS Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) (Mapzen, USGS and others), only when you turn it on, or open a project that has 3D terrain or relief shading on: Settings → Terrain |
| Magnetic declination | NOAA's [World Magnetic Model](https://www.ncei.noaa.gov/products/world-magnetic-model) (public domain) |
| Air traffic | [adsb.fi](https://github.com/adsbfi/opendata) (personal, non-commercial use) and [adsb.lol](https://adsb.lol) (ODbL) |
| Vessel traffic | [aisstream.io](https://aisstream.io), with your own free key, kept on your device |

These are free public services, polled no faster than each allows. For heavy use, point GenGIS at your own servers (Project → Map & search APIs).

## License

GenGIS is **free for noncommercial use** under the [PolyForm Strict License 1.0.0](LICENSE). That covers personal use, hobby projects, study and research, and noncommercial organizations such as charities, schools, public research, public safety, health, environmental and government organizations. See the license for the exact terms.

**Commercial use, changes and redistribution need a commercial license.** Get in touch through [github.com/lcintron](https://github.com/lcintron).

Versions up to and including 0.16.2 were released under the MIT License and stay available under it. Bundled MapLibre GL JS (BSD 3-Clause), polygon-clipping (MIT), html-to-image (MIT) and the Lucide icons (ISC) keep their own licenses, and so do the parts of the map code adapted from [Leaflet](js/mapkit/LICENSE-leaflet) (BSD 2-Clause) and [Leaflet-Geoman](js/mapkit/LICENSE-geoman) (MIT). Live data services have their own terms of use, which apply to whoever uses them.

## For developers

```bash
node serve.js 8080        # web app at http://localhost:8080 (any static web server works)
npm install && npm start  # desktop app (Electron)
npm test                  # automated tests, no installs needed
```

`make` runs the same tasks (`make serve`, `make build`, `make release DRY=1`).

- **Tests** cover cloud sign-in and sync against a fake Microsoft and a fake Google, the desktop app's sign-in, load and stress runs, and checks of the page itself. They run on every pull request.
- **Releases** run in CI: Actions → Release → Run workflow on `main`, or `gh workflow run release.yml -f bump=auto`. The version bump follows conventional commits. The workflow tags the release, builds the Windows, macOS and Linux installers, publishes a GitHub Release and deploys the site. A dry run only reports the version. The macOS app is universal and ad-hoc signed until the Apple signing secrets (`APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) are set, after which it is signed with a Developer ID and notarized by Apple; **macOS build (manual)** builds it on demand without cutting a release.
- **Android** builds in CI: Actions → Android → Run workflow, or any pull request that touches the app.
  - It makes a debug APK for testing.
  - Once the signing secrets are set, it also makes a signed `.aab` for Google Play and a signed `.apk`.
  - Locally (needs JDK 21+ and the Android SDK, both come with Android Studio):
    - `make apk` builds the test APK into `out/gengis-debug.apk`.
    - `make emulator` starts an emulator, then `make apk-run` builds, installs and opens the app on it (or on a phone with USB debugging on).
    - Local builds are signed with your machine's debug key, which stays the same between builds. Its SHA-1 (`keytool -list -v -keystore ~/.android/debug.keystore -storepass android`) can go in a Google Android client for testing Google Drive.
    - To work in Android Studio instead: `npm run android:sync`, then open `android/`.
- **Android signing** (once):
  - Create an upload key: `keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000`.
  - Add the repository secrets `ANDROID_KEYSTORE_BASE64` (the file, base64-encoded), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.
  - Keep the key safe: Google Play only accepts updates signed with it.

<details>
<summary><b>Setting up cloud sync</b> (once, for whoever hosts GenGIS)</summary>

Each provider stays hidden until GenGIS has its app registration. The consent screens use `privacy.html`, `terms.html` and the logos in `branding/store/`: 120 px for Google, 215 px for Microsoft.

**OneDrive** (Microsoft Entra app registration)

1. [entra.microsoft.com](https://entra.microsoft.com) → App registrations → New registration: name **GenGIS**, supported accounts **any Entra ID tenant and personal Microsoft accounts**.
2. Authentication → Add a platform:
   - **Single-page application**, redirect URIs `https://g2.luiscintron.com/` and `http://localhost:8080/`. No client secret.
   - **Mobile and desktop applications**, redirect URI `http://127.0.0.1`, for the desktop app. Microsoft accepts any port with it. Not `http://localhost`: Microsoft ignores the port of a localhost address, so the single-page `http://localhost:8080/` entry would claim the desktop app's sign-in. (`http://localhost` can stay registered too, for desktop versions before 0.17.4.)
   - On the same **Mobile and desktop applications** platform, the redirect URI `com.luiscintron.gengis://oauth`, for the Android app.
3. API permissions → Microsoft Graph, delegated: `Files.ReadWrite.AppFolder`, `offline_access`, `openid`, `profile`, `email`. Users consent for themselves.
4. Branding & properties:
   - logo `branding/store/gengis-logo-215.png`;
   - home page, terms and privacy URLs;
   - publisher domain `g2.luiscintron.com`, verified by `.well-known/microsoft-identity-association.json`;
   - then publisher verification, which lets more Microsoft 365 organizations allow the app.
5. Put the Application (client) ID in `CLIENT_ID` in `js/cloud-onedrive.js`. Use this one registration everywhere (web, desktop, Android), adding platforms to it. A second registration would get a folder of its own.

A web sign-in lasts 24 hours, and GenGIS renews it on start-up, usually without asking. The desktop and Android apps stay signed in, the sign-in kept encrypted by the operating system.

**Google Drive** (Google Cloud project)

1. [console.cloud.google.com](https://console.cloud.google.com) → new project **GenGIS** → enable the **Google Drive API**.
2. Google Auth Platform:
   - **Branding**: name **GenGIS**, logo `branding/store/gengis-logo-120.png`, home page, privacy and terms URLs, authorized domain `luiscintron.com`.
   - **Audience**: External.
   - **Data access**: `openid`, `email`, `profile` and `.../auth/drive.file`, which reaches only files GenGIS creates.
3. Clients → **Web application**, with JavaScript origins `https://g2.luiscintron.com` and `http://localhost:8080`. Put its ID in `WEB_CLIENT_ID` in `js/cloud-gdrive.js`.
4. Clients → **Desktop app**. Put its ID in `PROVIDERS.gdrive` in `electron/cloudauth.js`. Keep its secret out of the repository:
   - add it as the repository secret `GOOGLE_DESKTOP_CLIENT_SECRET`;
   - for development, put `{"googleDesktopSecret": "…"}` in `electron/cloud-secrets.json` (ignored by git).
5. Clients → **Android**, package `com.luiscintron.gengis` and the SHA-1 fingerprint of the key the app is signed with. Nothing goes in the code: Google matches the app by its package and key. Add one client per key: the upload key (builds from CI) and, once on Google Play, Play's app signing key (Play Console → App integrity).
6. Keep all the clients in this one project, so each can see the files the others created.
7. Publish the app (Audience → Publish) and submit the branding for verification.

A web sign-in lasts one hour; after that, a tap on **Sign in** reconnects, and nothing is lost meanwhile. The desktop and Android apps stay signed in.

</details>
