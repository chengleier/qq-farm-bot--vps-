const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');

(async () => {
    const core = path.resolve(__dirname, '../core');
    const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'farm-nas-'));
    const env = { ...process.env, FARM_AUTO_START: '0', FARM_DATA_DIR: path.join(temp, 'data'),
        FARM_HOST_DATA_DIR: path.join(temp, 'host'), FARM_RUNTIME_DIR: path.join(temp, 'runtime'),
        FARM_SESSION_SOCKET: path.join(temp, 'host.sock'), FARM_RUNTIME_MODE: 'fork', FARM_RELEASE_ID: 'docker' };
    fs.mkdirSync(env.FARM_DATA_DIR);
    fs.writeFileSync(path.join(env.FARM_DATA_DIR, 'accounts.json'), JSON.stringify({ accounts: [{ id: '1', name: 'Offline deployment test', code: '', platform: 'wx', autoStart: false, createdAt: 100, updatedAt: 100 }], nextId: 2 }));
    const port = await new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => resolve(p)); }); });
    env.ADMIN_PORT = String(port);
    Object.assign(process.env, env);
    const localRequire = createRequire(path.join(core, 'client.js'));
    const { SessionClient } = localRequire('./dist/session/ipc');
    const children = []; let logs = '';
    function start(args) {
        const child = spawn(process.execPath, args, { cwd: core, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
        children.push(child); return child;
    }
    async function stop(child) { if (child.exitCode !== null || child.signalCode) return; const done = new Promise(resolve => child.once('exit', resolve)); child.kill(); await done; }
    const base = `http://127.0.0.1:${port}`;
    async function ready() {
        for (let n = 0; n < 120; n++) { try { const value = await (await fetch(base + '/api/game-version')).json(); if (value.serviceSummary.hostRunning) return value; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
        throw new Error('Production startup failed: ' + logs.slice(-2000));
    }
    try {
        const host = start(['dist/session/host.js']);
        for (let n = 0; n < 80; n++) { try { const client = await SessionClient.open('control', 200); client.close(); break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
        const backend = start(['client.js']); const before = await ready();
        const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) })).json();
        assert.equal(login.ok, true);
        const headers = { 'x-admin-token': login.data.token, 'x-account-id': '1', 'Content-Type': 'application/json' };
        async function request(url, body) { const response = await fetch(base + url, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined }); assert.equal(response.status, 200, url); return response.json(); }
        const saved = await request('/api/settings/save', { autoCodeRefresh: { enabled: true, intervalMinutes: 47 }, prioritize2x2Crops: true, prioritizeGrowthTasks: true, goldenBugKeepCount: 5, goldenBugRoundLimit: 12 });
        assert.equal(saved.ok, true); assert.equal(saved.data.autoCodeRefresh.intervalMinutes, 47);
        const settings = (await request('/api/settings')).data;
        assert.equal(settings.prioritize2x2Crops, true); assert.equal(settings.prioritizeGrowthTasks, true); assert.equal(settings.goldenBugKeepCount, 5);
        for (const url of ['/api/currency-ledger?days=1', '/api/operation-ledger?scene=farm&days=1', '/api/operation-ledger?scene=ranch&days=1']) { const result = await request(url); assert.equal(result.ok, true); assert.deepEqual(result.data.entries, []); }
        assert.equal((await request('/api/accounts')).data.accounts[0].running, false);
        for (const id of [1032, 1033, 20307]) assert.equal((await fetch(base + `/game-config/seed_images_named/seed_images/${id}.png`)).status, 200);
        const html = await (await fetch(base)).text(); const bundle = html.match(/src="([^"]+\.js)"/)[1];
        assert.equal((await fetch(base + bundle)).status, 200);
        await stop(backend); assert.equal(host.exitCode, null);
        start(['client.js']); const after = await ready();
        assert.notEqual(before.serviceSummary.backendInstanceId, after.serviceSummary.backendInstanceId);
        const client = await SessionClient.open('control'); assert.deepEqual((await client.call('listSessions')).sessions, []); client.close();
        assert.equal((await request('/api/settings')).data.autoCodeRefresh.intervalMinutes, 47);
        assert.equal((await request('/api/accounts')).data.accounts[0].running, false);
        fs.writeFileSync(path.join(__dirname, 'nas-production-verification.json'), JSON.stringify({ productionBoot: true, emptyHost: true, backendRestartKeepsHost: true, settingsPersistence: true, ledgerEndpoints: true, staticAssets: true, realGameTested: false }, null, 2));
        console.log('PASS isolated production host/backend boot; new settings and ledgers; static assets; backend restart preserves host and auth; no game login');
    } finally {
        for (const child of children.reverse()) await stop(child);
        fs.rmSync(temp, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });

