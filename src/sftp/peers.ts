import * as path from 'path'
import { Injector } from '@angular/core'
import { ConfigService, ProfilesService } from 'tabby-core'
import { RemoteFs } from './remote'
import { connectionKeyFromProfile } from './history'
import { writeDiag } from '../diag'

/**
 * 让左侧栏可以浏览「另一台 SSH 主机」。
 *
 * 难点不在 SFTP，而在于 Tabby 没有导出 SSHSession 类，无法直接 new 一个连接。
 * 但 tabby-ssh 导出了 SSHTabComponent，它的 setupOneSession() 内部才去
 * `new SSHSession(injector, profile)` 并 start()。所以这里构造一个「假标签页」，
 * 只提供 setupOneSession 需要的成员，借用它的建连逻辑，得到一个不入 UI 的会话。
 */

export interface PeerProfile {
    id: string
    name: string
    label: string
    key: string
    user: string
    host: string
    port: string
    profile: any
}

export interface PeerConnection {
    profileId: string
    key: string
    label: string
    user: string
    fs: RemoteFs
    session: any
    /** true = 本插件自己建立的连接，关闭面板时要销毁；false = 复用了已有标签页/多路复用会话 */
    owned: boolean
}

const CONNECT_TIMEOUT = 30000

function errText (error: any): string {
    const msg = error?.message ?? String(error)
    if (/timed? ?out|超时/i.test(msg)) {
        return msg
    }
    return msg || '未知错误'
}

/** 超时后仍然要兜住迟到的会话，避免留下看不见的连接 */
function withTimeout<T> (promise: Promise<T>, ms: number, onLate?: (value: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
            if (settled) {
                return
            }
            settled = true
            reject(new Error(`连接超时（${Math.round(ms / 1000)} 秒）：该主机可能需要交互式认证，请先在标签页里连接一次`))
        }, ms)
        promise.then(value => {
            if (settled) {
                onLate?.(value)
                return
            }
            settled = true
            clearTimeout(timer)
            resolve(value)
        }, error => {
            if (settled) {
                return
            }
            settled = true
            clearTimeout(timer)
            reject(error)
        })
    })
}

let sshModuleCache: any = null

/** 与内置 tabby-ssh 取到同一份模块实例：先走 Tabby 的模块桥接，再退回磁盘路径 */
function loadSshModule (): any {
    if (sshModuleCache) {
        return sshModuleCache
    }
    const attempts: string[] = ['tabby-ssh']
    try {
        attempts.push(path.join(path.dirname(process.execPath), 'resources', 'builtin-plugins', 'tabby-ssh'))
    } catch {
        // 非 Electron 环境
    }
    const resourcesPath = (process as any).resourcesPath
    if (resourcesPath) {
        attempts.push(path.join(resourcesPath, 'builtin-plugins', 'tabby-ssh'))
    }
    for (const target of attempts) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = require(target)
            if (mod?.SSHTabComponent) {
                sshModuleCache = mod
                writeDiag('peer-ssh-module', { target })
                return mod
            }
        } catch (error) {
            writeDiag('peer-ssh-module-fail', { target, error: errText(error) })
        }
    }
    return null
}

export class PeerSessionManager {
    private cache = new Map<string, PeerConnection>()
    private profilesService: any = null
    private multiplexer: any = null

    constructor (private injector: Injector) { }

    // ---------- 主机列表 ----------

    async list (): Promise<PeerProfile[]> {
        const raw = await this.rawProfiles()
        const result: PeerProfile[] = []
        for (const p of raw) {
            if (!p || p.type !== 'ssh' || p.isTemplate || !p.options?.host) {
                continue
            }
            const full = this.expand(p)
            const options = full.options ?? {}
            const label = connectionKeyFromProfile(full)
            result.push({
                id: p.id || label,
                name: String(p.name || options.host || label),
                label,
                key: label,
                user: String(options.user ?? ''),
                host: String(options.host ?? ''),
                port: String(options.port ?? '') || '22',
                profile: p,
            })
        }
        const seen = new Set<string>()
        return result.filter(p => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    }

    private async rawProfiles (): Promise<any[]> {
        const service = this.profilesServiceOf()
        if (service) {
            try {
                const list = await service.getProfiles({ includeBuiltin: false })
                if (Array.isArray(list)) {
                    return list
                }
            } catch (error) {
                writeDiag('peer-profiles-fail', errText(error))
            }
        }
        try {
            const config = this.injector.get(ConfigService)
            return Array.isArray(config?.store?.profiles) ? config.store.profiles : []
        } catch {
            return []
        }
    }

    private profilesServiceOf (): any {
        if (this.profilesService) {
            return this.profilesService
        }
        try {
            this.profilesService = this.injector.get(ProfilesService)
        } catch {
            this.profilesService = null
        }
        return this.profilesService
    }

    /** 展开继承的分组默认值，否则 options 里可能缺 auth / privateKeys / jumpHost */
    private expand (profile: any): any {
        try {
            const service = this.profilesServiceOf()
            if (service?.getConfigProxyForProfile) {
                return service.getConfigProxyForProfile(profile)
            }
        } catch {
            // 退回原始 profile
        }
        return profile
    }

    // ---------- 建连 ----------

    async acquire (peer: PeerProfile): Promise<PeerConnection> {
        const cached = this.cache.get(peer.id)
        if (cached) {
            // 会话被服务端断开或标签页关掉后，缓存里的连接已经不可用
            if (cached.fs.connected) {
                return cached
            }
            this.release(peer.id)
        }

        const mod = loadSshModule()
        if (!mod?.SSHTabComponent?.prototype?.setupOneSession) {
            throw new Error('无法加载 Tabby 内置 SSH 模块（tabby-ssh），请确认使用的是官方版本')
        }

        const service = this.profilesServiceOf()
        const full = this.expand(peer.profile)
        const mux = this.multiplexerOf(mod)

        // 已有同名连接（当前标签页或别的标签页开着这台机器）就直接复用，避免多建一条 SSH
        let existing: any = null
        try {
            existing = await mux?.getSession(full)
        } catch {
            existing = null
        }

        const fake = this.fakeTab(mod, service, mux)
        let session: any = null
        try {
            session = await withTimeout(
                Promise.resolve(mod.SSHTabComponent.prototype.setupOneSession.call(fake, this.injector, full, true)),
                CONNECT_TIMEOUT,
                late => {
                    writeDiag('peer-late-session', { host: peer.label })
                    try {
                        late?.destroy?.()
                    } catch {
                        // ignore
                    }
                },
            )
        } catch (error) {
            writeDiag('peer-connect-fail', { host: peer.label, error: errText(error) })
            throw new Error(errText(error))
        }

        const connection: PeerConnection = {
            profileId: peer.id,
            key: peer.key,
            label: peer.label,
            user: peer.user,
            fs: new RemoteFs(session),
            session,
            owned: !existing || existing !== session,
        }
        this.cache.set(peer.id, connection)
        writeDiag('peer-connected', { host: peer.label, owned: connection.owned })
        return connection
    }

    private multiplexerOf (mod: any): any {
        if (this.multiplexer) {
            return this.multiplexer
        }
        try {
            this.multiplexer = this.injector.get(mod.SSHMultiplexerService)
        } catch (error) {
            writeDiag('peer-mux-fallback', errText(error))
            try {
                this.multiplexer = new mod.SSHMultiplexerService(this.profilesServiceOf())
            } catch {
                this.multiplexer = null
            }
        }
        return this.multiplexer
    }

    /**
     * 借用 SSHTabComponent.setupOneSession 的最小宿主。
     * 它只用到 sshMultiplexer / profilesService / injector / attachSessionHandler /
     * write / startSpinner / stopSpinner / translate，其余一律留空。
     */
    private fakeTab (mod: any, profilesService: any, mux: any): any {
        const proto = mod.SSHTabComponent.prototype
        const fake: any = {
            injector: this.injector,
            sshMultiplexer: mux,
            profilesService,
            translate: { instant: (s: string) => s },
            write: () => undefined,
            startSpinner: () => undefined,
            stopSpinner: () => undefined,
            attachSessionHandler: () => ({ unsubscribe: () => undefined }),
        }
        // setupOneSession 里会递归调用 this.setupOneSession（跳板机），这里指回原型
        fake.setupOneSession = function (injector: any, profile: any, multiplex?: boolean) {
            return proto.setupOneSession.call(this, injector, profile, multiplex)
        }
        return fake
    }

    // ---------- 释放 ----------

    release (profileId: string): void {
        const conn = this.cache.get(profileId)
        if (!conn) {
            return
        }
        this.cache.delete(profileId)
        this.destroy(conn)
    }

    disposeAll (): void {
        for (const conn of this.cache.values()) {
            this.destroy(conn)
        }
        this.cache.clear()
    }

    private destroy (conn: PeerConnection): void {
        if (!conn.owned) {
            return
        }
        try {
            conn.session?.destroy?.()
        } catch (error) {
            writeDiag('peer-destroy-fail', errText(error))
        }
    }
}
