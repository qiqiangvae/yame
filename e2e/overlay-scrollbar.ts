import assert from 'node:assert/strict';
import { barMetrics } from '../src/lib/overlayScrollbar';

// Nothing to scroll: no thumb at all.
assert.equal(barMetrics(300, 300, 0), null);
assert.equal(barMetrics(300, 299, 0), null, 'sub-pixel overflow is not scrolling');

// Content exactly twice the viewport: thumb is half the track (min does not bite).
const half = barMetrics(300, 600, 0);
assert.ok(half);
assert.equal(half.length, 150);
assert.equal(half.travel, 150);
assert.equal(half.offset, 0);

// At the end of the travel the thumb sits flush with the bottom of the track.
const bottom = barMetrics(300, 600, 300);
assert.ok(bottom);
assert.equal(bottom.offset, 150);

// Mid scroll is proportional.
const mid = barMetrics(300, 600, 150);
assert.ok(mid);
assert.equal(mid.offset, 75);

// Very long content clamps to the minimum length instead of shrinking to a dot.
const long = barMetrics(300, 30_000, 0);
assert.ok(long);
assert.equal(long.length, 28);
assert.equal(long.travel, 272);

// Off-range scroll positions never push the thumb outside the track.
const clamped = barMetrics(300, 600, 9_999);
assert.ok(clamped);
assert.equal(clamped.offset, clamped.travel);
const negative = barMetrics(300, 600, -50);
assert.ok(negative);
assert.equal(negative.offset, 0);

// A view taller than its content keeps the thumb inside the track regardless.
const short = barMetrics(120, 240, 0, 40);
assert.ok(short);
assert.equal(short.length, 60);

// Zero-sized containers (hidden panels) never produce a thumb.
assert.equal(barMetrics(0, 100, 0), null);

console.log('overlay scrollbar metrics ok');