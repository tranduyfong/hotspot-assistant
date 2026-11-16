import test from 'node:test';
import assert from 'node:assert/strict';
import { filterLots, lotStatus, positionIndex, randomLots } from '../public/lot-filters.mjs';

const state = {
  pending: [
    { code: 'AS-09', subdivision: 'Ánh Sao' }, { code: 'AS-090', subdivision: 'Ánh Sao' },
    { code: 'TH-01', subdivision: 'Thiên Hà' }, { code: 'TH-02', subdivision: 'Thiên Hà' },
  ],
  approvals: [{ code: 'AS-09' }], recognizedCodes: ['AS-09', 'AS-090'],
};
test('position filters distinguish confirmed, OCR awaiting review, and no detected position', () => {
  const index = positionIndex(state);
  assert.equal(lotStatus('AS-09', index), 'confirmed');
  assert.equal(lotStatus('AS-090', index), 'unresolved');
  assert.equal(lotStatus('TH-01', index), 'missing');
  assert.deepEqual(filterLots(state, { status: 'unresolved' }).map(p => p.code), ['AS-090']);
  assert.deepEqual(filterLots(state, { status: 'missing', query: ' thiên hà ' }).map(p => p.code), ['TH-01', 'TH-02']);
  assert.deepEqual(filterLots(state, { status: 'confirmed', query: 'TH' }), []);
  assert.equal(filterLots(state).length, 4);
});
test('random selection samples unique codes only from the filtered population, without mutation', () => {
  const lots = Array.from({ length: 31 }, (_, i) => ({ code: `AS-${i}` }));
  for (const count of [10, 20]) {
    const sampled = randomLots(lots, count);
    assert.equal(sampled.length, count);
    assert.equal(new Set(sampled.map(p => p.code)).size, count);
    assert.ok(sampled.every(p => lots.includes(p)));
  }
  const visible = filterLots(state, { status: 'missing' });
  assert.deepEqual(randomLots(visible, 20, () => 0), visible);
  assert.equal(randomLots([...visible, ...visible], 20).length, 2);
  assert.equal(randomLots([], 20).length, 0);
  assert.deepEqual(lots.map(p => p.code), Array.from({ length: 31 }, (_, i) => `AS-${i}`));
});
