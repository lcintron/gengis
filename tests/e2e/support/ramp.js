// A terrain tile for the elevation spec: a ramp whose Terrarium height is 1,000 m plus the pixel's column plus a
// quarter of a meter per row, so the height the app reads back at a point says which pixel of which tile it read -
// in both directions, which is what catches a tile drawn a pixel out, read at a corner, or read at the wrong size.
// Any zoom, column or row answers with the same ramp: what is being measured is where in a tile a point lands, not
// which tile is asked for.
//
// Built here, from nothing but Node's own zlib, as a PNG the way the real AWS tiles are: color type 2, 8 bits a
// channel, no alpha channel (so every pixel reads back as alpha 255 in the browser, which the module needs to treat
// it as data). The spec answers both services with it; a PNG body is decoded whatever the address's extension says.
'use strict';
const zlib = require('zlib');

// CRC-32 as PNG defines it (the table, then one pass): no dependency for eight lines of arithmetic.
const CRC_TABLE = (() => {
  const t = new Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// One PNG chunk: its length, its name, its bytes, and the check of the two.
function chunk(name, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(name, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

// Terrarium: the height is R x 256 + G + B / 256 - 32768, blue being the fraction of a meter.
function terrarium(meters) {
  const v = Math.round((meters + 32768) * 256);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// What the ramp holds at a pixel of a tile (the spec works out where a point falls and expects this).
const rampMeters = (x, y) => 1000 + x + y / 4;

const built = new Map(); // what has been built already (the same tile is asked for many times in a run)

// The tile, `size` pixels square, from a height at each pixel.
function tilePng(size, metersAt, tag) {
  if (built.has(tag)) return built.get(tag);
  const raw = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 3);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b] = terrarium(metersAt(x, y));
      raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bits a channel
  ihdr[9] = 2;  // color type 2: RGB, no alpha
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
  built.set(tag, png);
  return png;
}

const rampPng = size => tilePng(size, rampMeters, 'ramp/' + size);
// One height everywhere: for the readings a spec wants to be a given number (the deepest trench, the highest summit).
const flatPng = (size, meters) => tilePng(size, () => meters, 'flat/' + size + '/' + meters);

// Hills, `top` meters high in the middle of every tile of level 12 and nought along its edges: the same hills whichever
// level they are read at, as real ground is.
function hillPng(size, top, z) {
  const k = Math.PI * Math.pow(2, 12 - z) / size;
  return tilePng(size, (x, y) => top * Math.pow(Math.sin(k * (x + 0.5)) * Math.sin(k * (y + 0.5)), 2), 'hill/' + size + '/' + top + '/' + z);
}

module.exports = { rampPng, flatPng, hillPng, terrarium, rampMeters };
