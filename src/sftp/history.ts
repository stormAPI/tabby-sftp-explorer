import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * 路径记忆：
 *   - 远程：按连接（user@host:port）分别记，换机器/端口就是另一份
 *   - 本地：全局共用一份，不跟随连接变化（同一台电脑上浏览文件的习惯不该被 SSH 地址影响）
 * 存在 Tabby 的配置目录里（与 config.yaml 同级），跨 Tabby 重启生效。
 */

export interface ConnectionPaths {
    local?: string
    remote?: string
    localRecents?: string[]
    remoteRecents?: string[]
    updatedAt?: number
}

interface HistoryData {
    version: number
    connections: { [key: string]: ConnectionPaths }
}

const FILE_NAME = 'sftp-explorer-history.json'
const MAX_CONNECTIONS = 300
const MAX_RECENTS = 15
const WRITE_DELAY = 300

/** 本地路径的固定存储键：与任何 SSH 连接无关 */
export const SHARED_LOCAL_KEY = '__local__'

function directoryCandidates (): string[] {
    const dirs: string[] = []
    const env = process.env ?? {}
    if (env.APPDATA) {
        dirs.push(path.join(env.APPDATA, 'tabby'))
    }
    if (process.platform === 'darwin') {
        dirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'tabby'))
    }
    if (env.XDG_CONFIG_HOME) {
        dirs.push(path.join(env.XDG_CONFIG_HOME, 'tabby'))
    }
    dirs.push(path.join(os.homedir(), '.config', 'tabby'))
    dirs.push(path.join(os.homedir(), '.tabby'))
    dirs.push(os.homedir())
    return dirs
}

let filePathCache: string|null = null

export function historyFilePath (): string {
    if (filePathCache) {
        return filePathCache
    }
    const dirs = directoryCandidates()
    let target = dirs[0]
    for (const dir of dirs) {
        try {
            if (fs.statSync(dir).isDirectory()) {
                target = dir
                break
            }
        } catch {
            // 换下一个候选
        }
    }
    try {
        fs.mkdirSync(target, { recursive: true })
    } catch {
        target = os.homedir()
    }
    filePathCache = path.join(target, FILE_NAME)
    return filePathCache
}

function emptyData (): HistoryData {
    return { version: 1, connections: {} }
}

function readData (): HistoryData {
    try {
        const raw = fs.readFileSync(historyFilePath(), 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && parsed.connections && typeof parsed.connections === 'object') {
            return { version: 1, connections: parsed.connections }
        }
    } catch {
        // 首次运行、文件损坏或无权限：都按空历史处理
    }
    return emptyData()
}

/** 去掉本地路径末尾的分隔符，盘符根（`C:\`）保持原样 */
export function normalizeLocalPath (p: string): string {
    const v = (p ?? '').trim()
    if (!v) {
        return v
    }
    if (/^[a-zA-Z]:[\\/]$/.test(v)) {
        return v.charAt(0).toUpperCase() + ':\\'
    }
    const stripped = v.replace(/[\\/]+$/, '')
    return stripped || v
}

/** 去掉远程路径末尾的斜杠，根目录保持 `/` */
export function normalizeRemotePath (p: string): string {
    const v = (p ?? '').trim()
    if (!v) {
        return v
    }
    const stripped = v.replace(/\/+$/, '')
    return stripped || '/'
}

/**
 * 连接标识：`user@host:port`。
 * 用户要求「按 IP 和端口记住位置」，所以端口必须进 key；用户名也带上，
 * 因为同一台机器不同账号的 home 不同。
 */
export function connectionKeyFromProfile (profile: any): string {
    const options = profile?.options ?? {}
    const host = String(options.host ?? '').trim()
    if (!host) {
        const name = String(profile?.name ?? '').trim()
        return name ? `profile:${name}` : ''
    }
    const user = String(options.user ?? '').trim()
    const rawPort = String(options.port ?? '').trim()
    const port = rawPort || '22'
    return `${user ? `${user}@` : ''}${host.toLowerCase()}:${port}`
}

export function connectionKey (terminal: any): string {
    return connectionKeyFromProfile(terminal?.profile ?? terminal?._profile ?? terminal?.tab?.profile ?? null)
}

/**
 * 旧版本把本地路径也按连接分开存。升级时把最近使用的那条迁到全局键，
 * 并清掉各连接里的本地字段，避免「换个 SSH 地址本地目录就变」的旧行为残留。
 */
function migrateLocalToShared (data: HistoryData): boolean {
    let changed = false
    if (!data.connections[SHARED_LOCAL_KEY]) {
        let best: ConnectionPaths|null = null
        let bestAt = -1
        for (const key of Object.keys(data.connections)) {
            const conn = data.connections[key]
            if (key === SHARED_LOCAL_KEY || !conn || !conn.local) {
                continue
            }
            const at = conn.updatedAt ?? 0
            if (at >= bestAt) {
                best = conn
                bestAt = at
            }
        }
        if (best && best.local) {
            const recents = Array.isArray(best.localRecents) ? best.localRecents : [best.local]
            data.connections[SHARED_LOCAL_KEY] = {
                local: best.local,
                localRecents: recents.filter(p => !!p).slice(0, MAX_RECENTS),
                updatedAt: Date.now(),
            }
            changed = true
        }
    }

    for (const key of Object.keys(data.connections)) {
        if (key === SHARED_LOCAL_KEY) {
            continue
        }
        const conn = data.connections[key]
        if (conn.local !== undefined || conn.localRecents !== undefined) {
            delete conn.local
            delete conn.localRecents
            changed = true
        }
        if (!conn.remote && !conn.remoteRecents?.length) {
            delete data.connections[key]
            changed = true
        }
    }
    return changed
}

export class HistoryStore {
    private data: HistoryData
    private timer: any = null
    private removed = new Set<string>()

    constructor () {
        this.data = readData()
        if (migrateLocalToShared(this.data)) {
            this.schedule()
        }
    }

    get (key: string): ConnectionPaths {
        if (!key) {
            return {}
        }
        return this.data.connections[key] ?? {}
    }

    recents (key: string, side: 'local'|'remote'): string[] {
        const conn = this.get(key)
        const list = side === 'local' ? conn.localRecents : conn.remoteRecents
        return Array.isArray(list) ? list.slice() : []
    }

    /** 记录某一侧当前停留的目录（内存即时生效，落盘去抖） */
    remember (key: string, side: 'local'|'remote', target: string): void {
        if (!key || !target) {
            return
        }
        const conn = this.data.connections[key] ?? (this.data.connections[key] = {})
        const value = side === 'local' ? normalizeLocalPath(target) : normalizeRemotePath(target)
        if (!value) {
            return
        }
        const field = side === 'local' ? 'local' : 'remote'
        const listField = side === 'local' ? 'localRecents' : 'remoteRecents'
        let changed = false

        if (conn[field] !== value) {
            conn[field] = value
            changed = true
        }
        const list = Array.isArray(conn[listField]) ? conn[listField]! : []
        if (list[0] !== value) {
            conn[listField] = [value, ...list.filter(p => p !== value)].slice(0, MAX_RECENTS)
            changed = true
        }
        if (changed) {
            conn.updatedAt = Date.now()
            this.schedule()
        }
    }

    /**
     * 清除记录。传 side 只清该侧（本地清全局键、远程清当前连接），
     * 不传则整条连接都清掉。
     */
    forget (key: string, side?: 'local'|'remote'): void {
        if (!key) {
            return
        }
        const conn = this.data.connections[key]
        if (!conn) {
            return
        }
        if (!side) {
            delete this.data.connections[key]
            this.removed.add(key)
            this.schedule()
            return
        }
        if (side === 'local') {
            delete conn.local
            delete conn.localRecents
        } else {
            delete conn.remote
            delete conn.remoteRecents
        }
        conn.updatedAt = Date.now()
        if (!conn.local && !conn.remote && !conn.localRecents?.length && !conn.remoteRecents?.length) {
            delete this.data.connections[key]
            this.removed.add(key)
        }
        this.schedule()
    }

    flush (): void {
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
        // 与磁盘合并，避免多个窗口互相覆盖
        const merged: HistoryData = { version: 1, connections: { ...readData().connections } }
        for (const key of Object.keys(this.data.connections)) {
            merged.connections[key] = this.data.connections[key]
        }
        for (const key of this.removed) {
            delete merged.connections[key]
        }
        this.removed.clear()

        // 全局本地路径不参与「最久未用淘汰」
        const keys = Object.keys(merged.connections).filter(k => k !== SHARED_LOCAL_KEY)
        if (keys.length > MAX_CONNECTIONS) {
            keys.sort((a, b) => (merged.connections[a].updatedAt ?? 0) - (merged.connections[b].updatedAt ?? 0))
            for (const key of keys.slice(0, keys.length - MAX_CONNECTIONS)) {
                delete merged.connections[key]
            }
        }

        // 其它窗口可能还按旧格式写入了各连接的 local，落盘前统一收敛到全局键
        migrateLocalToShared(merged)

        const target = historyFilePath()
        const tmp = `${target}.tmp`
        try {
            fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8')
            fs.renameSync(tmp, target)
            this.data = merged
        } catch {
            // 磁盘不可写时静默失败，功能降级为仅本次会话有效
        }
    }

    private schedule (): void {
        if (this.timer) {
            return
        }
        this.timer = setTimeout(() => {
            this.timer = null
            this.flush()
        }, WRITE_DELAY)
        if (this.timer && typeof this.timer.unref === 'function') {
            this.timer.unref()
        }
    }
}

let shared: HistoryStore|null = null

export function historyStore (): HistoryStore {
    if (!shared) {
        shared = new HistoryStore()
    }
    return shared
}
