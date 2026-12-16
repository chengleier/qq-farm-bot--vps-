const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const temporaryData = fs.mkdtempSync(path.join(os.tmpdir(), 'muyue-integration-'));
process.env.FARM_DATA_DIR = temporaryData;
test.after(() => fs.rmSync(temporaryData, { recursive: true, force: true }));

test('new upstream HTTP routes have callable provider methods alongside retained refresh APIs', () => {
    const { createDataProvider } = require('../dist/runtime/data-provider');
    const provider = createDataProvider({ workers: {}, globalLogs: [], accountLogs: [], store: {},
        getAccounts: () => ({ accounts: [] }), callWorkerApi: async () => null });
    const directory = path.join(__dirname, '../src/controllers/admin');
    function visit(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) { visit(file); continue; }
            if (!entry.name.endsWith('.ts')) continue;
            const text = fs.readFileSync(file, 'utf8');
            for (const match of text.matchAll(/ctx\.provider\.(\w+)\(/g)) {
                if (text.includes(`typeof ctx.provider.${match[1]} === 'function'`)) continue;
                assert.equal(typeof provider[match[1]], 'function', `${entry.name}: ${match[1]}`);
            }
        }
    }
    visit(directory);
    for (const method of ['refreshAccountCode', 'getCurrentYishuHuanfuActivity', 'sellYishuHuanfuSweetPotato', 'scanYishuHuanfuFriendShops']) assert.equal(typeof provider[method], 'function');
});

test('merged item and plant configs have unique identifiers and preserve real activity sale conditions', () => {
    for (const name of ['ItemInfo', 'Plant']) {
        const rows = require(`../src/gameConfig/${name}.json`);
        assert.equal(new Set(rows.map(row => row.id)).size, rows.length, name);
    }
    const rows = require('../src/gameConfig/ItemInfo.json');
    for (const id of [1032, 1033, 20307]) assert.ok(rows.find(row => row.id === id).sell_cond.includes('2026111708'));
});

test('new activity directory resolves to the upstream yishuhuanfu page', () => {
    const { buildActivityDirectory } = require('../dist/services/activity-center');
    const entries = buildActivityDirectory([{ id: '2026111707', name: '以薯换福', beginTime: 100, endTime: 200 }], null, null, null, null);
    assert.equal(entries[0].gameplayKey, 'yishuhuanfu');
    assert.equal(entries[0].detailTarget, 'yishuhuanfu');
});

test('retained WxLoginService adapts legacy credentials and preserves a rotated checkpoint on failure', async () => {
    const { WxLoginService } = require('../dist/services/wx-login/service');
    const service = new WxLoginService();
    const { getChannel } = require('../dist/services/wx-login/channels/registry');
    const channel = getChannel('appstore');
    const originalRefresh = channel.refresh;
    const checkpoint = { refreshToken: 'rotated-refresh', accessToken: 'rotated-access' };
    let received;
    channel.refresh = async (credential, context) => {
        received = credential;
        await context.onRotated({ ...credential, ...checkpoint });
        throw new Error('buffer unavailable');
    };
    try { await assert.rejects(service.refreshLoginBuffer({ openid: 'test', loginBuffer: 'old-buffer', refreshtoken: 'legacy-refresh', accesstoken: 'legacy-access' }), error => {
        assert.equal(received.refreshToken, 'legacy-refresh');
        assert.equal(received.accessToken, 'legacy-access');
        assert.equal(error.refreshtoken, checkpoint.refreshToken);
        assert.equal(error.accesstoken, checkpoint.accessToken);
        return true;
    }); } finally { channel.refresh = originalRefresh; }
});
