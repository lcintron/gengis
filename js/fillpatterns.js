/* GenGIS - fill patterns for shapes: instead of a flat fill, a shape can be hatched, cross-hatched, dotted or
 * gridded. Each is an 8x8 px tile drawn in the shape's fill color, repeated across the shape at a fixed size on
 * screen whatever the zoom; the shape's fill opacity still dims the whole thing.
 *
 * The tile is drawn here and registered with the map engine by js/mapkit/draw.js, which is what puts it on the
 * shape: the pattern is part of the shape's style (fillPattern), so it follows the object through a redraw, a hide
 * and show, an undo and a save with nothing to re-apply.
 */
window.MB = window.MB || {};
(function (MB) {
  'use strict';

  // id -> label, in the order the picker shows them. 'solid' is the plain fill (no pattern).
  MB.fillPatterns = {
    solid: 'Solid', hachure: 'Diagonal', cross: 'Cross-hatch', horizontal: 'Horizontal',
    vertical: 'Vertical', grid: 'Grid', dots: 'Dots'
  };

  const TILE = 8; // the tile's size in px: fixed on screen, at every zoom

  MB.fillPattern = {
    TILE,
    // One tile, drawn into a 2D context whose units are the tile's own 8x8. Lines are 1.3 wide; dots are filled.
    // The diagonals run corner to corner rather than being a turned tile, because a turned tile does not repeat.
    tile(pattern, color, ctx) {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.3;
      const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
      switch (pattern) {
        case 'horizontal': line(0, 4, 8, 4); break;
        case 'vertical': line(4, 0, 4, 8); break;
        case 'grid': line(0, 4, 8, 4); line(4, 0, 4, 8); break;
        case 'dots': ctx.beginPath(); ctx.arc(4, 4, 1.3, 0, 2 * Math.PI); ctx.fill(); break;
        case 'cross': line(-1, 9, 9, -1); line(-1, -1, 9, 9); break;
        default: line(-1, 9, 9, -1); break; // hachure
      }
    },
    // Apply (or clear) a pattern on a shape's fill; answers whether one was set. Nothing but the style changes: the
    // map draws the tile from it (js/mapkit/draw.js).
    apply(layer, style) {
      if (!layer || !layer.setStyle) return false;
      const on = !!(style && style.fill && style.fillPattern && style.fillPattern !== 'solid');
      layer.setStyle({ fillPattern: on ? style.fillPattern : null });
      return on;
    }
  };
})(window.MB);
