const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('hosted RPC attribution survives completion and gateway process never duplicates backend ledger writes', async () => {
    const filename = path.resolve(__dirname, '../dist/utils/network.js');
    const localRequire = createRequire(filename);
    const writes = [];
    const env = { FARM_ACCOUNT_ID: 'offline-test' };
    const ledger = {
        pickAttribution: (pending, recent) => ({ pending, recent }),
        observeBalance: (...args) => writes.push(args),
        observeDelta: (...args) => writes.push(args),
    };
    const sandbox = { module: { exports: {} }, exports: {}, process: { env }, Buffer, console,
        URL, URLSearchParams, setTimeout, clearTimeout,
        require: name => name === '../services/currency-ledger' ? ledger : localRequire(name) };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + `
        module.exports.testApi = {
            setHosted: value => { hosted = value; },
            attribution: currentLedgerAttribution,
            balance: recordLedgerBalance,
            item: recordLedgerItemChange,
        };`, sandbox, { filename });
    const network = sandbox.module.exports;
    let complete;
    network.testApi.setHosted({ request: () => new Promise(resolve => { complete = resolve; }) });
    const request = network.sendMsgAsync('gamepb.shoppb.ShopService', 'BuyGoods', Buffer.alloc(0));
    assert.equal(network.testApi.attribution().pending[0].methodName, 'BuyGoods');
    complete({ body: Buffer.alloc(0) }); await request;
    const done = network.testApi.attribution();
    assert.equal(done.pending.length, 0); assert.equal(done.recent.at(-1).methodName, 'BuyGoods');
    network.testApi.balance('gold', 100);
    assert.equal(writes.length, 1);
    env.FARM_GATEWAY_WORKER = '1';
    network.testApi.balance('gold', 200); network.testApi.item('coupon', 3, 1);
    assert.equal(writes.length, 1);
});
