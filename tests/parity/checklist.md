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
| MAP-10 | Credits list the base map and every active data source, and only while it is on | e2e:tiles.spec.js (base map) + e2e:live.spec.js (the border overlays and a service of the user's own, on and off again) + unit:datalayers.test.js (a shared credit, a project switch, a service's own copyright text) + manual:W,A (the live traffic networks) | | |
| MAP-11 | Map fills its area after any resize | e2e:mobile.spec.js (the window, the panel opening and its width) + manual:W (anything else) | | |
| MAP-12 | Objects and location behave across the antimeridian | manual:W | | |

What MAP-10 covers: a data layer puts its credit up when it goes on and takes that very text back when it goes off,
including a border overlay unticked in Settings and a project opened with the layers off after one that had them on;
a credit several layers share (the FAA's, the boundary one) stays until the last of them is off; and a service the
user added is credited with the copyright text the service itself declares — its words alone, cleaned of the marks
that would reorder the line, cut to 60 characters and escaped inside one `<bdi>` of the app's own, never as markup —
or, while it declares nothing, with the name it was added under, or with the host it came from when a project file
brought it in with no name. Never with the FAA's. Imported files add no credit at all.

## Base maps and tiles

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| BASE-01 | Each built-in base map requests the expected tile URLs | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-02 | CARTO key and label options change the URLs | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-03 | User XYZ: letter and list subdomains, `{key}`, TMS, `{-y}`, 512 px, `{r}`, an option of the map library named in the address (`{tileSize}`), zoom limits, bounds | e2e:tiles.spec.js + unit:parity.test.js + unit:offline.test.js (the library's own defaults) | | |
| BASE-04 | User WMS: 1.1.1 and 1.3.0, EPSG:3857 and 4326, styles, extra parameters | e2e:tiles.spec.js (its addresses, and that a download of the view covers the ones the map asks for) + unit:parity.test.js | | |
| BASE-05 | Quadkey addresses | e2e:tiles.spec.js + unit:parity.test.js | | |
| BASE-06 | Blended source requests every sublayer; drawn at its opacities | e2e:tiles.spec.js + unit:offline.test.js (its sublayers' own addresses) + manual:W | | |
| BASE-07 | ATAK/MOBAC `.xml` and `.zip` import adds or updates providers, with a summary | e2e:tiles.spec.js (`.xml`) + manual:B (`.zip`) | | |
| BASE-08 | Base map is saved with the project; an unknown one falls back | e2e:fixtures.spec.js | | |
| BASE-09 | Tile fade setting | manual:W | | |
| BASE-10 | Prefetch of the next zoom when on; never on community servers | e2e:offline.spec.js (the level below the view really is fetched once the map is still, nothing is fetched on a volunteer-run server, and nothing at all when it is off) + unit:offline.test.js (the addresses it asks for) | | |

What `unit:parity.test.js` proves differs between the two fixtures it reads. `urls.json` holds the addresses
themselves and is what the next engine is held to: the node test works every one of them out again from the
provider definitions and plain slippy-map arithmetic, with none of the app's code in the way. `templates.json`
holds what the app hands the map library — option names and layer kinds that are this library's own vocabulary —
so it is a regression pin for as long as the app draws with Leaflet, and it is deleted with Leaflet, not carried
over.

## Offline

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| OFF-01 | Download area: estimate, cap, progress, cancel or a failure part-way (either leaves no tiles behind and no job running) | e2e:offline.spec.js (the tile count the dialog promises against what the cache holds afterwards, and the size it promises against 22 KB a tile; the cap on a volunteer-run server, which cannot be started over; the progress part-way through; a cancel that leaves no area and takes the cache with it) + unit:offline.test.js (the tile count and the estimate, 256 px and 512 px; a canceled download; one that stops on an error) | | |
| OFF-02 | Area listed, with the tiles the areas themselves say they hold; Go to; Re-download (leaving exactly what the new area covers); Delete removes only tiles no other area holds under the same address, whatever base map that area is on and however that address is spelled, and says what really happened; a download and a delete never run at once | e2e:offline.spec.js (the list and its count; a re-download; a delete from the panel, with its question and what it says; two areas over the same ground, where the first one deleted leaves everything the second covers) + unit:offline.test.js (download then delete, overlapping areas, one address under two providers, two tile sizes and two spellings, a provider or a key changed since, a narrower re-download, a delete during a download and a download during a delete, another window's areas) | | |
| OFF-03 | Downloaded tiles are served with the network off | e2e:sw.spec.js (an area downloaded on purpose, served with its server closed) + manual:A,B | | |
| OFF-04 | Viewed tiles are kept and served from the rolling cache | e2e:sw.spec.js (a tile the map drew, served with its server closed, where a tile nothing has in hand cannot be had at all) + manual:B | | |
| OFF-05 | Enabled data layers included in an area | manual:B | | |
| OFF-06 | App starts offline once installed, however its files are served | e2e:sw-installed.spec.js (the installed branch, which is what a user runs: the worker says it is on that branch, the app comes up offline from the cache it installed, an address with parameters comes up offline at the place it names, and an area is still served after the worker has been stopped and started again) + e2e:sw.spec.js (the development branch, where the app is served as localhost) + manual:B,A | | |
| OFF-07 | An area that is missing tiles it should hold is flagged for downloading again, with one notice, and what it stored under the old addresses is taken out of the cache once per device, without ever listing the cache (which a browser refuses above about 15,000 entries); a re-download clears the flag | e2e:offline.spec.js + unit:offline.test.js (what is deleted and what stays, the flags, the marker, a run cut short, a cache too large to list) | | |
| OFF-08 | The area cache is never left behind empty: deleting the last area takes it, and a tile drawn in the seconds after that does not make it again (a worker looking in an empty area cache for every tile, for ever) | e2e:sw.spec.js + e2e:offline.spec.js (the app's side of it) | | |
| OFF-09 | Update notice when a new release has installed itself | manual:B,A | | |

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
| DRAW-11 | Snapping to vertex, edge and line end, with its indicator; off when disabled — for the tool in hand, a selected object (vertices, a marker, a text, a circle's edge handle), the Move tool and a finger-dragged shape, both ways round, unticked by mouse or from the keyboard with the pointer resting on a catch, and at one tolerance everywhere | e2e:draw.spec.js + unit:snapping.test.js | | |
| DRAW-12 | A finger drags out a rectangle or circle; tap-tap still works | e2e:mobile.spec.js (the rectangle) + manual:A (the circle) | | |
| DRAW-13 | Tool hint per tool | e2e:draw.spec.js | | |
| DRAW-14 | Tool keys V G K M T L P R C S N I D A F | e2e:draw.spec.js | | |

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
| EDIT-10 | Undo and redo by button and key; they walk the drawing and leave as the user has them: the editing settings (snapping, continue drawing, measurement labels), the units and the coordinate format, which data layers are switched on, and the active layer (the step's own only when that layer is gone after the step) - and what is saved afterwards holds the user's values, never the step's | e2e:edit.spec.js + e2e:draw.spec.js (the settings, the units) + e2e:live.spec.js (a data layer) + e2e:layers.spec.js (the active layer) + unit:undosettings.test.js | | |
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
| OV-04 | Place names by zoom and toggle | e2e:overlays.spec.js (which kinds are drawn, the toggle, and one name held back until its own zoom) + manual:W (the rest of the zoom range) | | |
| OV-05 | Location: dot, ring, follow, recenter, drop pin | e2e:overlays.spec.js | | |
| OV-06 | Heading beam from the compass | manual:A | | |
| OV-07 | Presenter mode hides controls; objects still open popups | e2e:overlays.spec.js | | |
| OV-08 | Cast dialog | manual:W,A | | |

## Terrain

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| ELEV-01 | Elevation in the status line for the coordinates shown, in meters or feet by the unit setting, `≈` when zoomed out | e2e:elevation.spec.js + unit:elevation.test.js | | |
| ELEV-02 | Off by default; while off nothing is requested | e2e:elevation.spec.js + unit:elevation.test.js | | |
| ELEV-03 | No data, a failed or an offline lookup shows no value, never a wrong or an old one, and says which of those it is | e2e:elevation.spec.js + unit:elevation.test.js | | |
| ELEV-04 | The source is credited while on, and only then; a change of source changes the credit; the credit belongs to the readout, so an exported picture does not carry it | e2e:elevation.spec.js (both, with a real export whose drawn credit line is read) | | |
| ELEV-05 | One request per tile of ground, whoever asks and however often; a pointer flicked across tiles asks for none of them (one it rests on for 120 ms is asked for) | unit:elevation.test.js | | |
| ELEV-06 | On a touch screen: the map center after a move, a tapped point after a tap, and the long-press menu's "Elevation" line for a point chosen by hand | manual:A | | |
| ELEV-07 | A stored tile is shown at once and without the network, on a second visit too; a place with no data is remembered, a failure is not | e2e:elevstore.spec.js + unit:elevstore.test.js + unit:elevation.test.js | | |
| ELEV-08 | Settings says how much elevation is stored and Clear deletes it; while elevation is off the database is never opened | e2e:elevstore.spec.js + unit:elevation.test.js + unit:elevstore.test.js | | |
| ELEV-09 | A browser that keeps no database, or takes it away, still shows heights | e2e:elevstore.spec.js + unit:elevstore.test.js | | |
| ELEV-10 | Relief shading: off by default with nothing requested; switched on in Settings it lies on the base map and under every object, whichever base map comes; off again leaves nothing behind | e2e:terrain.spec.js + unit:terrain.test.js | | |
| ELEV-11 | Relief is credited while on, on the map and in an exported picture | e2e:terrain.spec.js + unit:terrain.test.js | | |
| ELEV-12 | Relief is saved with the project, only when on; undo leaves it alone | unit:terrain.test.js + e2e:terrain.spec.js | | |
| ELEV-13 | Ground seen before is shaded with no connection; ground never seen is simply not shaded, and is once the connection is back | e2e:terrain.spec.js + unit:terrain.test.js | | |
| ELEV-14 | A Mapterhorn that is slow or gone holds up neither the base map nor anything else; tiles it did not give are asked for again by themselves, less and less often, and not while the page is hidden | e2e:terrain.spec.js + unit:terrain.test.js | | |
| ELEV-15 | Relief switched while the graphics context is lost is as wanted once the map is back; an export that lacks some of it says so | e2e:terrain.spec.js + unit:terrain.test.js | | |
| ELEV-16 | 3D terrain: off by default; switched on it tilts a flat map, and the ground stands up only while the map is tilted; flat again the picture and every place are what they were | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-17 | On standing ground shapes, lines, pins and texts lie where the ground is; a click, a drawn corner, a dragged corner and a moved shape go by the place under the pointer; nothing behind a hill is caught through it | e2e:ground.spec.js | | |
| ELEV-18 | The camera goes on evenly as the ground comes up, goes down or passes under a flight, above and below the sea | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-19 | 3D terrain is saved with the project, only when on, and stands again after a lost graphics context | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-20 | A pin, text or label with a hill in front of it is faint and lets the pointer through, but for one that is selected or being edited; whole again once nothing hides it | e2e:ground.spec.js | | |
| ELEV-21 | Drags over hills leave the flat map the zoom it had; a zoom asked for meanwhile counts | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-22 | 3D terrain switched off or on while the map is tilted: the ground sinks or comes up, and the camera with it | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-23 | The zoom after tilting, untilting and switching 3D off is the zoom before, from 13 to 19, on level ground at any height and below the sea | e2e:ground.spec.js | | |
| ELEV-24 | A pin or text on a crest dragged by its head goes as far as the pointer; heights that arrive during a drag wait until it is let go | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-25 | Heights that come late raise the ground little by little, and the middle of the map with it | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-26 | On hills the scale bar says the map's scale, and a corner pulled a few pixels scales a shape a little | e2e:ground.spec.js | | |
| ELEV-27 | The zoom read out and saved is the one that was chosen; + and - go on from it | e2e:ground.spec.js | | |
| ELEV-28 | Relief and 3D are switched from a button on the map and its menu, by mouse, finger and keyboard | e2e:terrain.spec.js | | |
| ELEV-29 | A view saved in 3D on hills opens as it was, however far a mountainside before it has moved the zoom, and an earlier version reads the chosen zoom from the same file | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-30 | A pin put behind a hill of a still map is faint at once; selected from the list it is whole | e2e:ground.spec.js | | |
| ELEV-31 | A preset shape, ink and a shape drawn by finger are not bent by heights that arrive meanwhile; a context lost under a drag has its ground back before the release | e2e:ground.spec.js | | |
| ELEV-32 | Data layers, traffic, names and labels go by the zoom that is shown | unit:datalayers.test.js + unit:adsb.test.js | | |
| ELEV-33 | Grid and MGRS figures stand on their lines over hills, at the rails, and only where the slope is seen | e2e:ground.spec.js + unit:grids.test.js | | |
| ELEV-34 | Where no base map is drawn the hills still hide what is behind them, without streaks at tile borders | e2e:ground.spec.js | | |
| ELEV-35 | The grid's bottom figures follow what stands in the bottom corners, flat or not | e2e:camera.spec.js | | |
| ELEV-36 | Heights that arrive before, during or just after a Ctrl+drag close to the ground change neither the zoom nor the tilt, and a long drag gets them meanwhile | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-37 | Grid and MGRS figures stand on their lines also on coming back to ground seen before, by the view or by a project | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-38 | A 2x picture of standing ground has a half-transparent base map in it once, and the map on screen is as before afterwards | e2e:export.spec.js | | |
| ELEV-39 | On hills the wheel, a double click, a double tap, a pinch and the keys zoom from the zoom that was chosen: flat again and saved it is the one the map would have without the hills | e2e:ground.spec.js + unit:terrain.test.js | | |
| ELEV-40 | Before a mountainside a double click, a double tap, + and - (keys and buttons) zoom from where the camera is, never the other way; a key that moves or turns the map does not zoom, however quickly pressed; a context lost in the middle of a zoom changes neither, and fingers let go in motion glide on to a quarter of the chosen zoom | e2e:ground.spec.js + unit:terrain.test.js | | |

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
| LV-02 | An aircraft is drawn where it was last reported, at once, and does not jump on zoom | e2e:live.spec.js (the position) + manual:W,A (no jump on a zoom) | | |
| LV-03 | Click opens a popup that follows; drawing tools click through | e2e:live.spec.js | | |
| LV-04 | Legend, type filters, ground toggle | e2e:live.spec.js | | |
| LV-05 | Community networks in the native apps | manual:W,A | | |
| LV-06 | AIS receiver: vessels, labels, popup | e2e:live.spec.js + manual:W (aisstream) | | |
| LV-07 | MAVLink vehicles, trails, home, telemetry | unit:mavlink.test.js + manual:W | | |
| LV-08 | Flight logs: tracks, time bar, playback | unit:mavlink.test.js + unit:betaflight.test.js + manual:W | | |

## Export, projects, interface, platforms

| ID | Behavior | Verified by | Leaflet | MapLibre |
|---|---|---|---|---|
| EX-01 | PNG at 1x and 2x: the size the picture declares is the map's own (twice it at 2x), the base map is in it (a patch with nothing else on it is the tile's own color over the map's background, which the background alone is not), the pixel at a shape's middle is that shape's fill, and where the zoom buttons sit the picture shows that same map and no control | e2e:export.spec.js | | |
| EX-02 | JPEG is written as a JPEG; a PDF is a PDF - the version marker, a table of objects where the end of the file says it is, the end marker - carrying the map as a JPEG of the size it was drawn and exactly as long as the file says, on the paper and orientation chosen, inside the margins chosen | e2e:export.spec.js + unit:storage.test.js (the saving itself waits for the file) | | |
| EX-03 | Sharper tiles above 1x, with the fallback note | manual:B | | |
| EX-04 | Selection handles stay out of the picture and come back: the picture of a selected shape is the same picture, pixel for pixel, as of the unselected one | e2e:export.spec.js | | |
| EX-05 | Android share sheet | manual:A | | |
| EX-06 | The base map's credits are drawn into the picture (the providers require them), as the only words the export writes onto it | e2e:export.spec.js + e2e:elevation.spec.js (and not the elevation readout's own credit) | | |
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
