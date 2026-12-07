import { WxLoginService } from '../services/wx-login/service';
export {};
const { createScheduler } = require('../services/scheduler');
const TARGET_APP_ID = 'wx5306c5978fdb76e4';

/** Credential renewal lives in the manager process, never in game workers. */
function createAutoCodeRefreshService(deps: any) {
    const { store, log, addAccountLog, resolveWorkerControls } = deps;
    const wxLogin = deps.wxLogin || new WxLoginService();
    const scheduler = deps.scheduler || createScheduler('auto_code_refresh');
    const active = new Map<string, object>();
    const operations = new Map<string, Promise<any>>();
    const refreshes = new Map<string, Promise<boolean>>();
    const pendingRelogins = new Set<string>();
    const recoveries = new Map<string, { day: string; attempts: number; failures: number }>();
    const find = (id: string) => (store.getAccounts().accounts || []).find((a: any) => String(a.id) === id);
    const supported = (a: any) => a && a.platform === 'wx' && a.wxid && a.loginBuffer;
    const config = (id: string) => store.getConfigSnapshot(id).autoCodeRefresh || { enabled: true, intervalMinutes: 60 };
    const valid = (id: string, generation: object) => active.get(id) === generation && !!find(id);
    const fingerprint = (a: any) => JSON.stringify([a.platform, a.wxid, a.loginBuffer, a.refreshtoken, a.accesstoken]);

    function report(id: string, event: string, message: string, extra = {}): void {
        const a = find(id);
        if (!a) return;
        addAccountLog(event, message, id, a.name, extra);
        log(event.endsWith('failed') ? '错误' : '系统', message, { accountId: id, accountName: a.name, ...extra });
    }
    function recovery(id: string) {
        // Match the deployment's configured timezone instead of the UTC date.
        const day = new Date().toLocaleDateString('en-CA');
        let state = recoveries.get(id);
        if (!state || state.day !== day) {
            state = { day, attempts: 0, failures: 0 };
            recoveries.set(id, state);
        }
        return state;
    }
    function blocked(id: string): boolean {
        const s = recovery(id);
        return s.attempts >= 8 || s.failures >= 3;
    }
    async function locked<T>(id: string, operation: () => Promise<T>): Promise<T> {
        const previous = operations.get(id) || Promise.resolve();
        const next = previous.catch(() => undefined).then(operation);
        operations.set(id, next);
        try { return await next; }
        finally { if (operations.get(id) === next) operations.delete(id); }
    }

    async function renew(id: string, generation: object): Promise<any> {
        if (!valid(id, generation)) throw new Error('账号已停止或删除');
        let account = find(id);
        if (!supported(account)) throw new Error('账号缺少微信扫码凭证，请重新扫码');
        if (!account.refreshtoken) return account;
        const before = fingerprint(account);
        const session = {
            cookies: new Map<string, string>(), uuid: '', openid: account.wxid,
            loginBuffer: account.loginBuffer, refreshtoken: account.refreshtoken,
            accesstoken: account.accesstoken || '',
        };
        try {
            const refreshed = await wxLogin.refreshLoginBuffer(session);
            const latest = find(id);
            // A rescan or deletion supersedes this request. Never restore its
            // old credential set over a freshly authorized session.
            if (!latest || fingerprint(latest) !== before) throw new Error('微信凭证已更新，本次旧请求已取消');
            store.addOrUpdateAccount({ id, ...refreshed });
            account = find(id);
        } catch (error: any) {
            const latest = find(id);
            if (latest && fingerprint(latest) === before && (error.refreshtoken || error.accesstoken)) {
                store.addOrUpdateAccount({ id,
                    ...(error.refreshtoken ? { refreshtoken: error.refreshtoken } : {}),
                    ...(error.accesstoken ? { accesstoken: error.accesstoken } : {}),
                });
            }
            throw error;
        }
        if (!valid(id, generation)) throw new Error('账号已停止，本次启动已取消');
        return account;
    }

    async function issue(id: string, generation: object): Promise<any> {
        const account = await renew(id, generation);
        const before = fingerprint(account);
        const code = await wxLogin.issueCode({ loginBuffer: account.loginBuffer }, TARGET_APP_ID);
        if (!valid(id, generation) || fingerprint(find(id)) !== before) throw new Error('账号已停止或凭证已更新，本次换码已取消');
        if (!code) throw new Error('微信未返回登录 Code');
        store.addOrUpdateAccount({ id, code });
        return find(id);
    }

    async function launch(account: any, generation: object): Promise<boolean> {
        const id = String(account.id);
        if (!valid(id, generation)) return false;
        const controls = resolveWorkerControls();
        if (controls.hasWorker?.(id)) {
            await controls.restartWorker(account, () => valid(id, generation));
            return true;
        }
        return controls.startWorker(account);
    }

    function schedule(id: string): void {
        scheduler.clear(`refresh_${id}`);
        scheduler.clear(`keepalive_${id}`);
        const a = find(id);
        if (!active.has(id) || !supported(a)) return;
        if (a.refreshtoken) {
            scheduler.setIntervalTask(`keepalive_${id}`, 30 * 60_000, async () => {
                const generation = active.get(id)!;
                try {
                    await locked(id, () => renew(id, generation));
                    report(id, 'wx_credential_keepalive', '微信凭证续期成功');
                } catch (error: any) {
                    if (valid(id, generation)) report(id, 'wx_credential_keepalive_failed', `微信凭证续期失败: ${error.message}`);
                }
            }, { preventOverlap: true });
        }
        const cfg = config(id);
        if (cfg.enabled) scheduler.setIntervalTask(`refresh_${id}`, cfg.intervalMinutes * 60_000,
            () => refreshAccountCode(id, 'timer'), { preventOverlap: true });
    }

    function refreshAccountCode(accountId: string, reason = 'manual'): Promise<boolean> {
        const id = String(accountId);
        const current = refreshes.get(id);
        if (current) return current;
        const request = refreshCode(id, reason).finally(() => {
            if (refreshes.get(id) === request) refreshes.delete(id);
        });
        refreshes.set(id, request);
        return request;
    }

    async function refreshCode(accountId: string, reason: string): Promise<boolean> {
        const id = String(accountId);
        const generation = active.get(id);
        if (!generation || !supported(find(id))) return false;
        return locked(id, async () => {
            if (!valid(id, generation) || (reason !== 'manual' && !config(id).enabled)) return false;
            const controls = resolveWorkerControls();
            const recovering = reason !== 'timer' || !controls.isRunning(id);
            if (recovering && blocked(id)) {
                report(id, 'auto_relogin_blocked', '自动重登已暂停：连续失败 3 次或今日恢复已达 8 次，请检查网络或重新扫码');
                return false;
            }
            if (recovering) recovery(id).attempts++;
            try {
                const account = await issue(id, generation);
                if (!valid(id, generation) || (reason !== 'manual' && !config(id).enabled)) return false;
                scheduler.clear(`relogin_${id}`);
                pendingRelogins.delete(id);
                await controls.restartWorker(account, () => valid(id, generation));
                recovery(id).failures = 0;
                report(id, 'auto_code_refresh', '自动刷新 Code 成功，正在重新登录', { reason });
                return true;
            } catch (error: any) {
                if (!valid(id, generation)) return false;
                recovery(id).failures++;
                report(id, 'auto_code_refresh_failed', `自动刷新 Code 失败: ${error.message}`, { reason });
                if (recovering) scheduleRelogin(id, 'refresh_failed');
                return false;
            }
        });
    }

    function scheduleRelogin(accountId: string, reason = 'offline'): boolean {
        const id = String(accountId);
        if (!active.has(id) || !supported(find(id)) || !config(id).enabled) return false;
        if (pendingRelogins.has(id)) return true;
        if (blocked(id)) {
            report(id, 'auto_relogin_blocked', '自动重登已暂停，请检查网络或重新扫码');
            return false;
        }
        // A single delayed recovery per account; duplicate terminal IPC events
        // do not postpone it or issue concurrent one-use game codes.
        pendingRelogins.add(id);
        scheduler.setTimeoutTask(`relogin_${id}`, 5 * 60_000, () => {
            pendingRelogins.delete(id);
            return refreshAccountCode(id, reason);
        });
        report(id, 'auto_relogin_scheduled', '掉线后将在 5 分钟后自动换码重登', { reason });
        return true;
    }

    async function startAccount(account: any, useExistingCode = false): Promise<boolean> {
        const id = String(account.id);
        if (resolveWorkerControls().isRunning(id)) return false;
        const generation = {};
        active.set(id, generation);
        recoveries.delete(id);
        schedule(id);
        return locked(id, async () => {
            try {
                const resume = resolveWorkerControls().resumeAccountWorker;
                if (resume && !useExistingCode) {
                    const resumed = await resume(account, () => valid(id, generation));
                    if (resumed !== null) return resumed;
                }
                const fresh = supported(account) && !useExistingCode ? await issue(id, generation) : account;
                if (!valid(id, generation)) return false;
                return launch(fresh, generation);
            } catch (error: any) {
                if (!valid(id, generation)) return false;
                report(id, 'auto_code_refresh_failed', `启动前刷新 Code 失败: ${error.message}`);
                scheduleRelogin(id, 'refresh_failed');
                return false;
            }
        });
    }

    async function restartAccount(account: any, useExistingCode = false): Promise<boolean> {
        const id = String(account.id);
        stopAccount(id);
        const generation = {};
        active.set(id, generation);
        recoveries.delete(id);
        schedule(id);
        return locked(id, async () => {
            try {
                const controls = resolveWorkerControls();
                if (controls.stopAccountWorker) await controls.stopAccountWorker(account);
                else controls.stopWorker(id);
                if (!valid(id, generation)) return false;
                const fresh = supported(account) && !useExistingCode ? await issue(id, generation) : find(id);
                if (!fresh || !valid(id, generation)) return false;
                await controls.restartWorker(fresh, () => valid(id, generation));
                return true;
            } catch (error: any) {
                if (valid(id, generation)) {
                    report(id, 'auto_code_refresh_failed', `重启前刷新 Code 失败: ${error.message}`);
                    scheduleRelogin(id, 'refresh_failed');
                }
                return false;
            }
        });
    }

    function stopAccount(accountId: string): void {
        const id = String(accountId);
        active.delete(id);
        pendingRelogins.delete(id);
        for (const prefix of ['refresh', 'keepalive', 'relogin']) scheduler.clear(`${prefix}_${id}`);
    }
    function rescheduleAccount(accountId: string): void {
        const id = String(accountId);
        schedule(id);
        if (!config(id).enabled) {
            scheduler.clear(`relogin_${id}`);
            pendingRelogins.delete(id);
        } else if (active.has(id) && !resolveWorkerControls().isRunning(id)) {
            scheduleRelogin(id, 'settings_enabled');
        }
    }
    function stopAll(): void { active.clear(); pendingRelogins.clear(); scheduler.clearAll(); }
    function adoptAccount(account: any): void {
        const id = String(account.id);
        active.set(id, {});
        schedule(id);
    }
    return { startAccount, restartAccount, stopAccount, rescheduleAccount, scheduleRelogin, refreshAccountCode, stopAll, adoptAccount };
}
module.exports = { createAutoCodeRefreshService };
