'use strict';
/* Correctly rounded exp, atan, log and sin, for the one test that has to work a WMS bounding box out to its last
 * digit (tests/offline.test.js).
 *
 * Math.exp and friends are not pinned by the language: an engine may return either of the two doubles nearest the
 * true answer, and V8's became correctly rounded somewhere between Chromium 130 and 159. So the same arithmetic on
 * the same bits gives a slightly different box on an older engine - and the pinned addresses
 * (tests/fixtures/tiles/wms-engine.json) were recorded on a new one, where every answer is the nearest double there
 * is. Given these four, any engine old or new works the pinned addresses out exactly.
 *
 * Each is worked out in fixed point with 320 bits of fraction - far more than a double's 53 - and rounded to a
 * double once, at the end, half to even, as the hardware would. The series are the textbook ones; what matters is
 * only that they are carried far enough that the 320-bit answer is nearer the true one than any double is to its
 * neighbor. They are held to known values, and to a correctly rounded engine's own answers, in tests/offline.test.js.
 */

const BITS = 320n, ONE = 1n << BITS;
const bytes = new DataView(new ArrayBuffer(8));

// A double as a fixed-point number, exactly: a double is a whole number of halvings, so nothing is lost.
function fixed(v) {
  bytes.setFloat64(0, v);
  const b = bytes.getBigUint64(0);
  const sign = (b >> 63n) ? -1n : 1n, exponent = Number((b >> 52n) & 0x7ffn), fraction = b & ((1n << 52n) - 1n);
  if (exponent === 0) return sign * (fraction << (BITS - 1074n));           // subnormal
  const mantissa = fraction | (1n << 52n), shift = BITS + BigInt(exponent - 1075);
  return sign * (shift >= 0n ? mantissa << shift : mantissa >> -shift);
}

// And back to the nearest double, ties to even - the one rounding in the whole of this file.
function asDouble(t) {
  if (t === 0n) return 0;
  const negative = t < 0n;
  const a = negative ? -t : t;
  const shift = BigInt(a.toString(2).length) - 53n;   // down to 53 significant bits
  let m = shift > 0n ? a >> shift : a << -shift;
  if (shift > 0n) {
    const rest = a & ((1n << shift) - 1n), half = 1n << (shift - 1n);
    if (rest > half || (rest === half && (m & 1n))) m += 1n;               // half to even
  }
  const v = Number(m) * Math.pow(2, Number(shift - BITS));
  return negative ? -v : v;
}

const mul = (a, b) => (a * b) >> BITS;
const div = (a, b) => (a << BITS) / b;
// The whole number square root of a fixed-point value (Newton's method on integers).
function root(a) {
  const n = a << BITS;
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) { const next = (x + n / x) >> 1n; if (next >= x) return x; x = next; }
}

// atanh(z) = z + z^3/3 + z^5/5 + ..., which log is built from, and arctan's alternating twin.
function atanhSeries(z) {
  let sum = 0n, term = z;
  const z2 = mul(z, z);
  for (let k = 1n; term !== 0n; k += 2n) { sum += term / k; term = mul(term, z2); }
  return sum;
}
function atanSeries(z) {
  let sum = 0n, term = z, sign = 1n;
  const z2 = mul(z, z);
  for (let k = 1n; term !== 0n; k += 2n) { sum += sign * (term / k); term = mul(term, z2); sign = -sign; }
  return sum;
}
const LN2 = 2n * atanhSeries(ONE / 3n);                                    // 2 atanh(1/3)
const PI = 4n * (4n * atanSeries(ONE / 5n) - atanSeries(ONE / 239n));      // Machin's formula

// exp: take out whole multiples of ln 2, shrink what is left by 256 so the series converges fast, then square back.
function expFixed(x) {
  let k = x / LN2;
  if (x < 0n && x % LN2 !== 0n) k -= 1n;                                   // BigInt division truncates towards zero
  const small = (x - k * LN2) >> 8n;
  let sum = ONE, term = ONE;
  for (let n = 1n; term !== 0n; n++) { term = mul(term, small) / n; sum += term; }
  for (let i = 0; i < 8; i++) sum = mul(sum, sum);
  return k >= 0n ? sum << k : sum >> -k;
}
// log: halve or double into [1, 2), then 2 atanh((m - 1) / (m + 1)).
function logFixed(x) {
  let k = 0n, m = x;
  while (m >= 2n * ONE) { m >>= 1n; k++; }
  while (m < ONE) { m <<= 1n; k--; }
  return k * LN2 + 2n * atanhSeries(div(m - ONE, m + ONE));
}
// atan: fold into [0, 1], then halve the angle four times (atan z = 2 atan(z / (1 + sqrt(1 + z^2)))).
function atanFixed(x) {
  if (x < 0n) return -atanFixed(-x);
  if (x > ONE) return PI / 2n - atanFixed(div(ONE, x));
  let z = x;
  for (let i = 0; i < 4; i++) z = div(z, ONE + root(ONE + mul(z, z)));
  return atanSeries(z) << 4n;
}
// sin, by its series. Only ever called here with a latitude in radians, well inside one turn.
function sinFixed(x) {
  let sum = 0n, term = x;
  const x2 = mul(x, x);
  for (let n = 1n; term !== 0n; n += 2n) { sum += term; term = -mul(term, x2) / ((n + 1n) * (n + 2n)); }
  return sum;
}

const exp = v => asDouble(expFixed(fixed(v)));
const log = v => asDouble(logFixed(fixed(v)));
const atan = v => asDouble(atanFixed(fixed(v)));
const sin = v => (v === 0 ? v : asDouble(sinFixed(fixed(v))));  // (sin -0 is -0, which no series gives)

// This machine's Math with those four put in its place: what a module under test is handed.
function mathWithExactFunctions() {
  const m = {};
  for (const name of Object.getOwnPropertyNames(Math)) m[name] = Math[name];
  return Object.assign(m, { exp, log, atan, sin });
}

module.exports = { exp, log, atan, sin, mathWithExactFunctions, BITS: Number(BITS) };
