const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-static-routes-'));
process.env.FARM_DATA_DIR = directory;
process.env.ADMIN_PORT = '0';

test('game-config serves frontend icons and core resources with correct MIME and 404 for missing files', async t => {
    const express = require('express');
    const actualListen = express.application.listen;
    let server;
    express.application.listen = function (...args) {
        args[0] = 0;
        server = actualListen.apply(this, args);
        return server;
    };
    const { startAdminServer, stopAdminServer } = require('../dist/controllers/admin');
    t.after(async () => { express.application.listen = actualListen; await stopAdminServer(); fs.rmSync(directory, { recursive: true, force: true }); });
    startAdminServer({ runtimeEvents: new (require('node:events').EventEmitter)() });
    await new Promise(resolve => server.listening ? resolve() : server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const name of ['gold', 'coupon', 'diamond', 'gold-bean', 'fertilizer-normal', 'fertilizer-organic', 'illustrated-crop', 'illustrated-mutant']) {
        const response = await fetch(base + `/game-config/resource-icons/${name}.png`);
        assert.equal(response.status, 200, name);
        assert.match(response.headers.get('content-type'), /^image\/png/);
        const data = Buffer.from(await response.arrayBuffer());
        assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
        const original = fs.readFileSync(path.join(__dirname, `../../web/public/game-config/resource-icons/${name}.png`));
        assert.deepEqual(data, original, name);
    }
    assert.equal((await fetch(base + '/game-config/seed_images_named/seed_images/1032.png')).status, 200);
    const missing = await fetch(base + '/game-config/resource-icons/missing.png');
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /application\/json/);
});
