'use strict';
/* How many steps of the app's code a piece of work takes: for the tests that check the shape of the work - that a
 * list is not searched for every one of its entries - without a clock, which on a machine with other work on it says
 * anything at all. The same number on every run, however busy the machine.
 *
 * counting(ctx) makes the counter for a sandbox, before the app's scripts are loaded into it. steps(work) runs the
 * work and answers how often the blocks of those scripts ran (V8's own coverage counts), with one more for every
 * element a list was copied, joined or spread by: that is one step of the code however long the list.
 * steps(work, 'name') is how often the function of that name was called. What a pattern does inside a text is not
 * seen here. */
const assert = require('node:assert/strict');
const inspector = require('node:inspector');
const path = require('path');
const vm = require('vm');

const session = new inspector.Session();
const ask = (what, how) => { let out; session.post(what, how, (e, r) => { if (e) throw new Error(e.message); out = r; }); return out; };
// From here on, before any test loads a script: one compiled earlier has no counts of its blocks, and is used again.
session.connect();
ask('Profiler.enable');
ask('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

function counting(ctx) {
  vm.runInContext(`(() => {
    const A = Array.prototype, len = x => (Array.isArray(x) ? x.length : 1);
    globalThis.__copied = 0;
    for (const by of ['concat', 'slice', 'join', 'reverse']) {
      const real = A[by];
      A[by] = function (...a) { globalThis.__copied += this.length + (by === 'concat' ? a.reduce((n, x) => n + len(x), 0) : 0); return real.apply(this, a); };
    }
    const each = A[Symbol.iterator];
    A[Symbol.iterator] = function () { globalThis.__copied += this.length; return each.call(this); };
  })();`, ctx);
  return async function steps(work, name) {
    ask('Profiler.takePreciseCoverage'); // (which sets the counts back to nothing)
    ctx.__copied = 0;
    await work();
    const copied = ctx.__copied;
    // the app's scripts are the ones loaded under a name of their own, not from a place on the disk
    const fns = ask('Profiler.takePreciseCoverage').result.filter(s => s.url && !/^\w+:/.test(s.url) && !path.isAbsolute(s.url)).flatMap(s => s.functions);
    const n = fns.reduce((sum, f) => sum + f.ranges.reduce((k, r) => k + r.count, 0), 0);
    assert.ok(n > 0, 'the steps are counted at all');
    return name === undefined ? n + copied : fns.filter(f => f.functionName === name).reduce((sum, f) => sum + f.ranges[0].count, 0);
  };
}

module.exports = { counting };
