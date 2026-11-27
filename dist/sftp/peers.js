"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.PeerSessionManager = void 0;
const path = __importStar(require("path"));
const tabby_core_1 = require("tabby-core");
const remote_1 = require("./remote");
const history_1 = require("./history");
const diag_1 = require("../diag");
const CONNECT_TIMEOUT = 30000;
function errText(error) {
    const msg = error?.message ?? String(error);
    if (/timed? ?out|超时/i.test(msg)) {
        return msg;
    }
    return msg || '未知错误';
}
/** 超时后仍然要兜住迟到的会话，避免留下看不见的连接 */
function withTimeout(promise, ms, onLate) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) {
                return;
            }
            settled = true;
            reject(new Error(`连接超时（${Math.round(ms / 1000)} 秒）：该主机可能需要交互式认证，请先在标签页里连接一次`));
        }, ms);
        promise.then(value => {
            if (settled) {
                onLate?.(value);
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve(value);
        }, error => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
    });
}
let sshModuleCache = null;
/** 与内置 tabby-ssh 取到同一份模块实例：先走 Tabby 的模块桥接，再退回磁盘路径 */
function loadSshModule() {
    if (sshModuleCache) {
        return sshModuleCache;
    }
    const attempts = ['tabby-ssh'];
    try {
        attempts.push(path.join(path.dirname(process.execPath), 'resources', 'builtin-plugins', 'tabby-ssh'));
    }
    catch {
        // 非 Electron 环境
    }
    const resourcesPath = process.resourcesPath;
    if (resourcesPath) {
        attempts.push(path.join(resourcesPath, 'builtin-plugins', 'tabby-ssh'));
    }
    for (const target of attempts) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = require(target);
            if (mod?.SSHTabComponent) {
                sshModuleCache = mod;
                (0, diag_1.writeDiag)('peer-ssh-module', { target });
                return mod;
            }
        }
        catch (error) {
            (0, diag_1.writeDiag)('peer-ssh-module-fail', { target, error: errText(error) });
        }
    }
    return null;
}
class PeerSessionManager {
    constructor(injector) {
        this.injector = injector;
        this.cache = new Map();
        this.profilesService = null;
        this.multiplexer = null;
    }
    // ---------- 主机列表 ----------
    async list() {
        const raw = await this.rawProfiles();
        const result = [];
        for (const p of raw) {
            if (!p || p.type !== 'ssh' || p.isTemplate || !p.options?.host) {
                continue;
            }
            const full = this.expand(p);
            const options = full.options ?? {};
            const label = (0, history_1.connectionKeyFromProfile)(full);
            result.push({
                id: p.id || label,
                name: String(p.name || options.host || label),
                label,
                key: label,
                user: String(options.user ?? ''),
                host: String(options.host ?? ''),
                port: String(options.port ?? '') || '22',
                profile: p,
            });
        }
        const seen = new Set();
        return result.filter(p => (seen.has(p.id) ? false : (seen.add(p.id), true)));
    }
    async rawProfiles() {
        const service = this.profilesServiceOf();
        if (service) {
            try {
                const list = await service.getProfiles({ includeBuiltin: false });
                if (Array.isArray(list)) {
                    return list;
                }
            }
            catch (error) {
                (0, diag_1.writeDiag)('peer-profiles-fail', errText(error));
            }
        }
        try {
            const config = this.injector.get(tabby_core_1.ConfigService);
            return Array.isArray(config?.store?.profiles) ? config.store.profiles : [];
        }
        catch {
            return [];
        }
    }
    profilesServiceOf() {
        if (this.profilesService) {
            return this.profilesService;
        }
        try {
            this.profilesService = this.injector.get(tabby_core_1.ProfilesService);
        }
        catch {
            this.profilesService = null;
        }
        return this.profilesService;
    }
    /** 展开继承的分组默认值，否则 options 里可能缺 auth / privateKeys / jumpHost */
    expand(profile) {
        try {
            const service = this.profilesServiceOf();
            if (service?.getConfigProxyForProfile) {
                return service.getConfigProxyForProfile(profile);
            }
        }
        catch {
            // 退回原始 profile
        }
        return profile;
    }
    // ---------- 建连 ----------
    async acquire(peer) {
        const cached = this.cache.get(peer.id);
        if (cached) {
            // 会话被服务端断开或标签页关掉后，缓存里的连接已经不可用
            if (cached.fs.connected) {
                return cached;
            }
            this.release(peer.id);
        }
        const mod = loadSshModule();
        if (!mod?.SSHTabComponent?.prototype?.setupOneSession) {
            throw new Error('无法加载 Tabby 内置 SSH 模块（tabby-ssh），请确认使用的是官方版本');
        }
        const service = this.profilesServiceOf();
        const full = this.expand(peer.profile);
        const mux = this.multiplexerOf(mod);
        // 已有同名连接（当前标签页或别的标签页开着这台机器）就直接复用，避免多建一条 SSH
        let existing = null;
        try {
            existing = await mux?.getSession(full);
        }
        catch {
            existing = null;
        }
        const fake = this.fakeTab(mod, service, mux);
        let session = null;
        try {
            session = await withTimeout(Promise.resolve(mod.SSHTabComponent.prototype.setupOneSession.call(fake, this.injector, full, true)), CONNECT_TIMEOUT, late => {
                (0, diag_1.writeDiag)('peer-late-session', { host: peer.label });
                try {
                    late?.destroy?.();
                }
                catch {
                    // ignore
                }
            });
        }
        catch (error) {
            (0, diag_1.writeDiag)('peer-connect-fail', { host: peer.label, error: errText(error) });
            throw new Error(errText(error));
        }
        const connection = {
            profileId: peer.id,
            key: peer.key,
            label: peer.label,
            user: peer.user,
            fs: new remote_1.RemoteFs(session),
            session,
            owned: !existing || existing !== session,
        };
        this.cache.set(peer.id, connection);
        (0, diag_1.writeDiag)('peer-connected', { host: peer.label, owned: connection.owned });
        return connection;
    }
    multiplexerOf(mod) {
        if (this.multiplexer) {
            return this.multiplexer;
        }
        try {
            this.multiplexer = this.injector.get(mod.SSHMultiplexerService);
        }
        catch (error) {
            (0, diag_1.writeDiag)('peer-mux-fallback', errText(error));
            try {
                this.multiplexer = new mod.SSHMultiplexerService(this.profilesServiceOf());
            }
            catch {
                this.multiplexer = null;
            }
        }
        return this.multiplexer;
    }
    /**
     * 借用 SSHTabComponent.setupOneSession 的最小宿主。
     * 它只用到 sshMultiplexer / profilesService / injector / attachSessionHandler /
     * write / startSpinner / stopSpinner / translate，其余一律留空。
     */
    fakeTab(mod, profilesService, mux) {
        const proto = mod.SSHTabComponent.prototype;
        const fake = {
            injector: this.injector,
            sshMultiplexer: mux,
            profilesService,
            translate: { instant: (s) => s },
            write: () => undefined,
            startSpinner: () => undefined,
            stopSpinner: () => undefined,
            attachSessionHandler: () => ({ unsubscribe: () => undefined }),
        };
        // setupOneSession 里会递归调用 this.setupOneSession（跳板机），这里指回原型
        fake.setupOneSession = function (injector, profile, multiplex) {
            return proto.setupOneSession.call(this, injector, profile, multiplex);
        };
        return fake;
    }
    // ---------- 释放 ----------
    release(profileId) {
        const conn = this.cache.get(profileId);
        if (!conn) {
            return;
        }
        this.cache.delete(profileId);
        this.destroy(conn);
    }
    disposeAll() {
        for (const conn of this.cache.values()) {
            this.destroy(conn);
        }
        this.cache.clear();
    }
    destroy(conn) {
        if (!conn.owned) {
            return;
        }
        try {
            conn.session?.destroy?.();
        }
        catch (error) {
            (0, diag_1.writeDiag)('peer-destroy-fail', errText(error));
        }
    }
}
exports.PeerSessionManager = PeerSessionManager;
