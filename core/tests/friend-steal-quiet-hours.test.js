const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { normalizeAccountConfig } = require('../dist/config/account-config-rules');
const source = fs.readFileSync(path.join(__dirname, '../dist/services/friend/visit-strategy.js'), 'utf8');
function timeCheck(config, minutes) {
    const parse = source.match(/function parseTimeToMinutes\([^]*?\n}/)[0];
    const check = source.match(/function inFriendStealQuietHours\([^]*?\n}/)[0];
    return vm.runInNewContext(`${parse}\n${check}\ninFriendStealQuietHours()`, {
        getFriendStealQuietHours: () => config, getSystemClockMinutes: () => minutes,
    });
}
test('旧账号默认关闭，偷菜静默独立保存且不覆盖好友设置', () => {
    const old = normalizeAccountConfig({});
    assert.equal(old.friendStealQuietHours.enabled, false);
    assert.equal(old.friendStealQuietHours.start, '23:00');
    const saved = normalizeAccountConfig({friendStealQuietHours:{enabled:true,start:'22:00',end:'06:00'}}, old, 'patch');
    assert.deepEqual(saved.friendQuietHours, old.friendQuietHours);
    assert.deepEqual(normalizeAccountConfig(JSON.parse(JSON.stringify(saved))).friendStealQuietHours, saved.friendStealQuietHours);
    assert.equal(saved.friendStealQuietHours.enabled, true);
    assert.equal(saved.friendStealQuietHours.start, '22:00');
});
test('静默开关、跨午夜、日内边界、全天及无效时间', () => {
    const cfg = {enabled:true,start:'23:00',end:'07:00'};
    for (const [minute, expected] of [[1379,false],[1380,true],[0,true],[419,true],[420,false]])
        assert.equal(timeCheck(cfg,minute),expected);
    assert.equal(timeCheck({...cfg,enabled:false},0),false);
    assert.equal(timeCheck({...cfg,start:'09:00',end:'10:00'},540),true);
    assert.equal(timeCheck({...cfg,start:'09:00',end:'10:00'},600),false);
    assert.equal(timeCheck({...cfg,start:'07:00'},600),true);
    assert.equal(timeCheck({...cfg,start:'25:00'},0),false);
});
test('自动偷菜计划、加锁后、批量请求前及逐块重试均检查静默，手工操作保持独立', () => {
    const ts = fs.readFileSync(path.join(__dirname,'../src/services/friend/visit-strategy.ts'),'utf8');
    const scheduler = fs.readFileSync(path.join(__dirname,'../src/services/friend/scheduler.ts'),'utf8');
    assert.match(scheduler,/effectiveStealEnabled[^\n]+!inFriendStealQuietHours\(\)/);
    assert.match(scheduler,/const allowSteal[^\n]+!inFriendStealQuietHours\(\)/);
    assert.match(ts,/if \(stealEnabled && !inFriendStealQuietHours\(\) && status.stealable.length/);
    assert.match(ts,/for \(const landId of targetLands\) \{\s*if \(inFriendStealQuietHours\(\)\) break/);
});
