const test = require('node:test');
const assert = require('node:assert/strict');
const { ShareInfoCache } = require('../dist/utils/network-share-info');

test('hosted share cache snapshot restores daily state without sharing references or extending validity', () => {
    let day = '2026-12-04';
    const dependencies = { dateKey: () => day, normalizeId: value => String(value) };
    const gateway = new ShareInfoCache(dependencies);
    gateway.apply({ 7: { share_count: 2, is_claimed: true } });
    const snapshot = gateway.snapshot();
    const backend = new ShareInfoCache(dependencies);
    backend.restore(snapshot);
    assert.equal(backend.get(7).shareCount, '2');
    snapshot[0][1].shareCount = '999';
    assert.equal(backend.get(7).shareCount, '2');
    assert.equal(gateway.get(7).shareCount, '2');
    day = '2026-12-05';
    assert.equal(backend.get(7).shareCount, '0');
    assert.equal(backend.get(7).claimed, false);
});
