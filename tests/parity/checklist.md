# Parity checklist: Leaflet -> MapLibre

Every behavior the map library carries, and what proves it still works. One row per behavior; `Verified by` names the
test that covers it (`e2e:…`, `unit:…`) or the platforms it is checked on by hand (`manual:…`, `W` Windows desktop
app, `M` macOS app, `L` Linux app, `B` browser or PWA, `A` Android app); several are joined with `+`.

The `Leaflet` and `MapLibre` columns are filled in by hand when an engine is checked: `pass`, `fail` or `n/a`, with
the date. They stay empty until then.

## Map and camera

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| MAP-01 | Drag pans; wheel zooms toward the pointer | e2e:overlays.spec.js + manual:A (pinch) | | |
| MAP-02 | Zoom buttons step to the next whole level | e2e:overlays.spec.js | | |
| MAP-03 | Double-click zooms, except while measuring or drawing presets | e2e:draw.spec.js | | |
| MAP-04 | Arrow and +/- keys move the map | manual:W,B | | |
| MAP-05 | Center and zoom come back after a reload | e2e:fixtures.spec.js | | |
| MAP-06 | `?lat=&lon=&zoom=` and `?q=` open at that place | e2e:identify.spec.js | | |
| MAP-07 | Status line shows pointer coordinates, zoom, and MGRS when that grid is on | e2e:overlays.spec.js | | |
| MAP-08 | Scale bar follows zoom and units | e2e:overlays.spec.js | | |
| MAP-09 | Clock control when enabled | unit:clock.test.js + e2e:overlays.spec.js | | |
| MAP-10 | Credits list the base map and every active data source | e2e:tiles.spec.js (base map) + e2e:live.spec.js (the border overlays, a service of the user's own) + manual:W,A (the live traffic networks) | | |
| MAP-11 | Map fills its area after any resize | e2e:mobile.spec.js (the window, the panel opening and its width) + manual:W (anything else) | | |
| MAP-12 | Objects and location behave across the antimeridian | manual:W | | |

MAP-10's "every active data source" holds for the base map and for a data layer while it is on. Two faults of the
credits beyond that are known, both the app's own and neither anything to do with the map library; each is pinned by
a `test.fail()` in `live.spec.js`, and neither is fixed here.

- **A credit is never taken back.** `js/datalayers.js`, `disable`, does not remove what `enable` added (the live
  traffic sources do remove theirs). Anyone who switches off a border overlay — both are on by default — or any
  data layer goes on being shown its credit, as does anyone who opens a project with them off after one that had
  them on; only a reload clears it. A credit too many, never a missing one.
- **A service the user added is credited to the FAA.** `js/datalayers.js:327` credits every dataset whose group is
  not "Boundaries" with a link to the FAA's UDDS, and a custom ArcGIS service is built with the group "ArcGIS
  layers" (`:260-264`). Switching one on therefore puts an "FAA UDDS" link on the map for data the FAA has nothing
  to do with, names the user's own service nowhere, and — through the fault above — leaves that link there after
  the layer is switched off. It reaches custom ArcGIS layers only; imported files add no credit at all.

When either is fixed on main its test fails with "expected to fail, but passed" — a red run, which is the point: it
asks to be looked at, and the `test.fail` line is then taken out of that test.

## Base maps and tiles

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| BASE-01 | Each built-in base map requests the expected tile URLs | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-02 | CARTO key and label options change the URLs | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-03 | User XYZ: letter and list subdomains, `{key}`, TMS, `{-y}`, 512 px, `{r}`, zoom limits, bounds | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-04 | User WMS: 1.1.1 and 1.3.0, EPSG:3857 and 4326, styles, extra parameters | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-05 | Quadkey addresses | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-06 | Blended source requests every sublayer; drawn at its opacities | e2e:tiles.spec.js + manual:W | | |
| BASE-07 | ATAK/MOBAC `.xml` and `.zip` import adds or updates providers, with a summary | e2e:tiles.spec.js (`.xml`) + manual:B (`.zip`) | | |
| BASE-08 | Base map is saved with the project; an unknown one falls back | e2e:fixtures.spec.js | | |
| BASE-09 | Tile fade setting | manual:W | | |
| BASE-10 | Prefetch of the next zoom when on; never on community servers | e2e:offline.spec.js | | |

What `unit:parity.test.js` proves differs between the two fixtures it reads. `urls.json` holds the addresses
themselves and is what the next engine is held to: the node test works every one of them out again from the
provider definitions and plain slippy-map arithmetic, with none of the app's code in the way. `templates.json`
holds what the app hands the map library — option names and layer kinds that are this library's own vocabulary —
so it is a regression pin for as long as the app draws with Leaflet, and it is deleted with Leaflet, not carried
over.

Two offline-download failures are known today and pinned by `test.fail()` in `tiles.spec.js`; they are bugs of
`js/offline.js` as it stands, not of the move to another map library. When one is fixed on main its test fails
with "expected to fail, but passed" (a red run, which is the point: it asks to be looked at), and the `test.fail`
line is then taken out of the test.

- **512 px providers.** Their tiles are the 256 px grid one level up, addressed with that level, but a download
  counts tiles on the 256 px grid of each level it covers and labels each with the level below, so every address
  it stores names a tile of somewhere else. North of the equator and west of Greenwich — North America, Iberia,
  Ireland — those tiles exist, so the download reports success with nothing failed; elsewhere the row or column is
  past the end of that level's grid and every tile fails. Either way the area is blank offline, but for the tiles
  it had already been looked at with online, which the rolling cache (OFF-04) goes on answering — never the area
  that was downloaded. The download also fetches three to four times as many tiles as the view needs, and the
  dialog's tile count and size estimate are inflated the same way. It reaches any XYZ or quadkey provider whose
  tiles are 512 px: the MapTiler Streets and both Mapbox presets (which need the user's own key) and any provider a
  user sets to 512 px — no built-in base map, no WMS, no blended source and no ATAK import, none of which is ever
  512 px here.
- **Rows counted from the south (`{-y}` or TMS).** The row is flipped against the level the map is looking at
  instead of the level being addressed, so every level but the one on screen is wrong, shallower ones as much as
  deeper ones: a download straight out of the dialog (the view's level less two to plus three) is wrong on five of
  its six levels, an area re-downloaded from another zoom is wrong, and deleting an area while looking at another
  level leaves its tiles behind in the offline cache. The next level's prefetch asks for the wrong tiles too, but
  that only fills the browser's own cache, so there it costs wasted requests and no missing map. It reaches
  single-layer providers only — `tms` from an ATAK/MOBAC import with `<invertYCoordinate>true` or a definition
  carried in a project, and `{-y}` from an address typed in by hand; a blended source flips the row per level
  itself (`js/mapsources.js`, `subUrl`), and no built-in or preset base map is affected. The user sees missing or
  wrong tiles offline.

## Offline

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| OFF-01 | Download area: estimate, cap, progress, cancel | e2e:offline.spec.js | | |
| OFF-02 | Area listed; Go to; Re-download; Delete removes only tiles no other area covers | e2e:offline.spec.js | | |
| OFF-03 | Downloaded tiles are served with the network off | e2e:sw.spec.js + manual:A,B | | |
| OFF-04 | Viewed tiles are kept and served from the rolling cache | e2e:sw.spec.js + manual:B | | |
| OFF-05 | Enabled data layers included in an area | manual:B | | |
| OFF-06 | App starts offline once installed; update notice | manual:B,A | | |

## Layers

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| LAY-01 | Add, rename, delete, duplicate; new objects go to the active layer | e2e:layers.spec.js | | |
| LAY-02 | Hide and show a layer; hidden objects cannot be picked | e2e:layers.spec.js | | |
| LAY-03 | Locked layer or object: selectable, not editable, movable or deletable | e2e:layers.spec.js | | |
| LAY-04 | Reorder layers and objects; a click on an overlap picks the top one | e2e:layers.spec.js | | |
| LAY-05 | Grouped layer selects, moves, scales and deletes as one | e2e:edit.spec.js | | |
| LAY-06 | Object eye; zoom rule; a selected object stays shown | e2e:layers.spec.js | | |
| LAY-07 | Move an object to another layer | e2e:layers.spec.js | | |
| LAY-08 | Attribute fields and the attribute table | unit:importstyle.test.js + manual:W | | |

## Drawing

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| DRAW-01 | Marker by click, in the next palette color | e2e:draw.spec.js | | |
| DRAW-02 | Icon marker placed; color, size, outline, rotation | e2e:draw.spec.js + unit:iconmarkers.test.js | | |
| DRAW-03 | Line: click points, double-click finishes, Esc cancels | e2e:draw.spec.js | | |
| DRAW-04 | Line closed on its first point becomes a polygon | e2e:draw.spec.js | | |
| DRAW-05 | Polygon | e2e:draw.spec.js | | |
| DRAW-06 | Rectangle: diagonal, center, 3 points; a turned one stays turned | e2e:draw.spec.js + unit:shapes.test.js | | |
| DRAW-07 | Circle: two clicks; typed radius and unit place it with one click; Enter finishes | e2e:draw.spec.js | | |
| DRAW-08 | Preset shapes: drag a box, Shift keeps proportions, a click gives the default size | e2e:draw.spec.js | | |
| DRAW-09 | Image placed pinned or on the ground | e2e:draw.spec.js + manual:W (upload) | | |
| DRAW-10 | Continue drawing on and off | e2e:draw.spec.js | | |
| DRAW-11 | Snapping to vertex, edge and line end, with its indicator; off when disabled | e2e:draw.spec.js | | |
| DRAW-12 | A finger drags out a rectangle or circle; tap-tap still works | e2e:mobile.spec.js (the rectangle) + manual:A (the circle) | | |
| DRAW-13 | Tool hint per tool | e2e:draw.spec.js | | |
| DRAW-14 | Tool keys V G K M T L P R C S N I D A F | e2e:draw.spec.js | | |

DRAW-11's last half, "off when disabled", is a known failure today, pinned by a `test.fail()` in `draw.spec.js`: with
"Snap to other shapes" off, only the first object drawn really ignores snapping, because adding an object refreshes
the draw tools and that pushes the drawing plugin's own `snappable` default back onto them. When that is fixed on
main the test fails with "expected to fail, but passed" — a red run, asking for the `test.fail` line to be taken out.

## Text

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| TEXT-01 | Placing and typing is one undo step; an empty box leaves no trace | e2e:text.spec.js | | |
| TEXT-02 | Text on a hidden layer keeps its words across a reload | e2e:text.spec.js | | |
| TEXT-03 | An emptied text is removed with a notice; undo restores it | e2e:text.spec.js | | |
| TEXT-04 | A save during typing saves neither a draft nor a blank | e2e:text.spec.js | | |
| TEXT-05 | Font, size, colors, background, shadow, weight, alignment, anchors | e2e:labels.spec.js + unit:text.test.js | | |
| TEXT-06 | Size fixed on screen or scaling with the map | e2e:labels.spec.js + unit:textsize.test.js | | |
| TEXT-07 | Rotated text | e2e:edit.spec.js + unit:rotate.test.js | | |
| TEXT-08 | Edit text from the menu and from Properties | e2e:identify.spec.js | | |
| TEXT-09 | Text tool waits, with a notice, while its layer is hidden | e2e:text.spec.js | | |
| TEXT-10 | Native menu while typing in a box | manual:W | | |

## Ink

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| INK-01 | Shift + drag draws a stroke into Annotations; one undo step | e2e:ink.spec.js | | |
| INK-02 | Pen and highlighter: sizes and colors | e2e:ink.spec.js | | |
| INK-03 | Eraser wipes and splits strokes; one undo step | e2e:ink.spec.js | | |
| INK-04 | Hidden or locked Annotations layer is handled with a notice | e2e:ink.spec.js | | |
| INK-05 | Stylus draws, its eraser end erases, a palm does nothing, fingers pan | manual:A,W | | |

## Editing

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| EDIT-01 | Click selects; Shift-click adds; empty click and Esc deselect | e2e:edit.spec.js | | |
| EDIT-02 | Drag a vertex; drag a midpoint to add one; right-click a vertex to remove it | e2e:edit.spec.js | | |
| EDIT-03 | Right-click on a marker opens its menu and never removes it | e2e:edit.spec.js | | |
| EDIT-04 | Move tool drags an object; a turned rectangle stays square | e2e:edit.spec.js | | |
| EDIT-05 | Circle radius by handle and by the Properties field | e2e:edit.spec.js | | |
| EDIT-06 | Scale box: eight handles, Shift uniform, Alt from center, Esc cancels | e2e:edit.spec.js + unit:shapes.test.js | | |
| EDIT-07 | Rotate knob, Shift in 15 degree steps, angle readout, Properties angle | e2e:edit.spec.js + unit:rotate.test.js | | |
| EDIT-08 | Delete; duplicate; copy and paste style | e2e:edit.spec.js | | |
| EDIT-09 | Convert line and polygon; join lines; join shapes | e2e:edit.spec.js + unit:shapes.test.js | | |
| EDIT-10 | Undo and redo by button and key | e2e:edit.spec.js | | |
| EDIT-11 | Color, weight, opacity, dash, fill, pattern change the object | e2e:edit.spec.js + manual:W (look) | | |
| EDIT-12 | Ground image: move handle, resize, rotate | e2e:edit.spec.js | | |

## Labels and measuring

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| LBL-01 | Name label: show, position, size, color, background, map scaling | e2e:labels.spec.js + unit:labels.test.js | | |
| LBL-02 | Hover name tip after the delay | e2e:labels.spec.js | | |
| LBL-03 | Measurement labels per object and by the global setting; they follow edits | e2e:labels.spec.js | | |
| LBL-04 | Distance tool: total and segment labels; area tool | e2e:labels.spec.js | | |
| LBL-05 | A click on a label selects its object | e2e:labels.spec.js | | |
| LBL-06 | Changing units updates every label | e2e:labels.spec.js (a measurement label) + manual:W (a map of many) | | |

## Menus, identify, search

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| ID-01 | Object menu, multi-selection menu, map menu | e2e:identify.spec.js | | |
| ID-02 | Click on an object with attributes opens its popup; Select button | e2e:identify.spec.js | | |
| ID-03 | Click lists every data feature at the point; hover highlights | e2e:live.spec.js (the list) + manual:W (the highlight) | | |
| ID-04 | Declination readout on a click when on | e2e:overlays.spec.js | | |
| ID-05 | A popup pans into view and closes on a map click | e2e:identify.spec.js | | |
| SR-01 | Coordinate and MGRS search: view, pin, outline | e2e:identify.spec.js | | |
| SR-02 | Address search: results, pin, popup | e2e:identify.spec.js | | |
| SR-03 | Points of interest | manual:B | | |

## Overlays

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| OV-01 | Lat/long grid lines and labels, at edges or center | e2e:overlays.spec.js (the labels) + manual:W (the lines) | | |
| OV-02 | MGRS grid by zoom | e2e:overlays.spec.js (the labels) + manual:W (the lines) | | |
| OV-03 | Declination lines and labels | e2e:overlays.spec.js (the labels) + manual:W (the lines) | | |
| OV-04 | Place names by zoom and toggle | e2e:overlays.spec.js (which kinds are drawn, and the toggle) + manual:W (by zoom) | | |
| OV-05 | Location: dot, ring, follow, recenter, drop pin | e2e:overlays.spec.js | | |
| OV-06 | Heading beam from the compass | manual:A | | |
| OV-07 | Presenter mode hides controls; objects still open popups | e2e:overlays.spec.js | | |
| OV-08 | Cast dialog | manual:W,A | | |

## Data and live

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| DT-01 | ArcGIS layer loads for the view; subsets; opacity | e2e:live.spec.js (loads for the view) + manual:B (subsets, opacity, FAA) | | |
| DT-02 | LAANC tap picks one square | manual:B | | |
| DT-03 | Chart band effects and airport icons look right | manual:W | | |
| DT-04 | KML, KMZ, GeoJSON, shapefile as layers; popup, labels, symbols | unit:fileimports.test.js + unit:importstyle.test.js + e2e:live.spec.js (GeoJSON, popup) | | |
| DT-05 | Files dropped on the map | manual:W,B | | |
| DT-06 | GeoJSON export and import as objects | manual:W,B | | |
| LV-01 | Aircraft icons by type, turned by track, colored by altitude, labeled from zoom 8 | e2e:live.spec.js + unit:adsb.test.js | | |
| LV-02 | Icons glide between reports and do not jump on zoom | e2e:live.spec.js (the glide) + manual:W,A (no jump on a zoom) | | |
| LV-03 | Click opens a popup that follows; drawing tools click through | e2e:live.spec.js | | |
| LV-04 | Legend, type filters, ground toggle | e2e:live.spec.js | | |
| LV-05 | Community networks in the native apps | manual:W,A | | |
| LV-06 | AIS receiver: vessels, labels, popup | e2e:live.spec.js + manual:W (aisstream) | | |
| LV-07 | MAVLink vehicles, trails, home, telemetry | unit:mavlink.test.js + manual:W | | |
| LV-08 | Flight logs: tracks, time bar, playback | unit:mavlink.test.js + unit:betaflight.test.js + manual:W | | |

## Export, projects, interface, platforms

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| EX-01 | PNG at 1x and 2x: size, shapes present, controls absent | e2e:export.spec.js | | |
| EX-02 | JPEG; PDF paper, orientation, margins | e2e:export.spec.js + unit:storage.test.js | | |
| EX-03 | Sharper tiles above 1x, with the fallback note | manual:B | | |
| EX-04 | Selection handles stay out of the picture and come back | e2e:export.spec.js | | |
| EX-05 | Android share sheet | manual:A | | |
| PR-01 | Autosave and reload | e2e:text.spec.js | | |
| PR-02 | Recent projects | e2e:project-switch.spec.js | | |
| PR-03 | Every fixture loads and saves back identically | e2e:fixtures.spec.js | | |
| PR-04 | Schema 1 files migrate | e2e:fixtures.spec.js | | |
| PR-05 | Save and open `.gengis` files | unit:files.test.js + manual:W | | |
| PR-06 | Cloud sync | unit:cloudsync.test.js | | |
| UI-01 | Side panel collapse and resize refit the map | e2e:mobile.spec.js | | |
| UI-02 | Phone bottom sheet at 640 px and below | e2e:mobile.spec.js + manual:A | | |
| UI-03 | Toolbar side and docked strip move the map controls | e2e:mobile.spec.js (the side) + unit:ui.test.js (the room a docked strip leaves the scale bar) + manual:W (the strip itself) | | |
| UI-04 | Zoom buttons hidden and targets finger-sized on phones | e2e:mobile.spec.js + manual:A | | |
| UI-05 | Safe-area insets in the Android app | manual:A | | |
| PL-01 | Desktop app starts, opens links and files | unit:links.test.js + manual:W,M,L | | |
| PL-02 | Android app starts; back button | manual:A | | |
| PL-03 | PWA install and update | manual:B | | |
