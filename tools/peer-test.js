/* 左侧「其它 SSH 主机」能力离线测试。
 * 覆盖：profile 列表过滤、借用内置 setupOneSession 建连、复用会话不误销毁、
 * 以及本机/远程/主机间直传的四类传输组合。
 * 用法: node tools/peer-test.js <dist目录>
 */
require('core-js/proposals/reflect-metadata')

const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')

const target = path.resolve(process.argv[2] || 'dist')

let pass = 0
let fail = 0
function check (label, ok, detail = '') {
    if (ok) {
        pass++
        console.log(`PASS  ${label}${detail ? '  [' + detail + ']' : ''}`)
    } else {
        fail++
        console.log(`FAIL  ${label}${detail ? '  [' + detail + ']' : ''}`)
    }
}

// ---------- 宿主模块桩件 ----------
class ProfilesService {
    constructor (list) { this.list = list }
    async getProfiles () { return this.list }
    getConfigProxyForProfile (p) { return p }
}
class ConfigService { constructor () { this.store = {} } }
class NotificationsService {
    constructor () { this.errors = [] }
    error (a, b) { this.errors.push(`${a}: ${b}`) }
    info () {}
    notice () {}
}
class PlatformService { popupContextMenu () {} }
class LogService { create () { return { info () {}, warn () {}, error () {} } } }

const createdSessions = []
const destroyedSessions = []
let reuseSession = null
let lastFakeTab = null

function makeSession (profile) {
    const session = {
        open: true,
        profile,
        openSFTP: async () => ({ readdir: async () => [], stat: async () => ({ isDirectory: true }) }),
        destroy: () => destroyedSessions.push(profile.options.host),
    }
    createdSessions.push(session)
    return session
}

class SSHMultiplexerService {
    constructor () {}
    async getSession () { return reuseSession }
}

class SSHTabComponent {
    async setupOneSession (injector, profile) {
        lastFakeTab = this
        // 与真实实现一致：同主机已有多路复用会话时直接返回它
        return reuseSession || makeSession(profile)
    }
}

const fakeSshModule = { SSHTabComponent, SSHMultiplexerService }

const origLoad = Module._load
Module._load = function (request) {
    if (request === 'tabby-ssh') {
        return fakeSshModule
    }
    if (request === 'tabby-core') {
        return { ProfilesService, ConfigService, NotificationsService, PlatformService, LogService }
    }
    return origLoad.apply(this, arguments)
}

const { PeerSessionManager } = require(path.join(target, 'sftp', 'peers.js'))
const { SftpExplorerComponent } = require(path.join(target, 'sftp', 'explorer.component.js'))
const { listLocal } = require(path.join(target, 'sftp', 'local.js'))

function makeInjector (profilesService, mux) {
    return {
        get (token) {
            if (token === ProfilesService) {
                return profilesService
            }
            if (token === ConfigService) {
                return new ConfigService()
            }
            if (token === SSHMultiplexerService) {
                return mux
            }
            throw new Error('no provider for token')
        },
    }
}

// ---------- 1. 主机列表 ----------
async function testList () {
    const profiles = [
        { id: 'ssh:1', name: '生产机', type: 'ssh', options: { host: '10.0.0.5', user: 'alice', port: 2222 } },
        { id: 'ssh:2', name: '测试机', type: 'ssh', options: { host: 'Test.Example.com' } },
        { id: 'ssh:3', name: '无主机', type: 'ssh', options: {} },
        { id: 'local:1', name: '本机 PowerShell', type: 'local', options: {} },
        { id: 'ssh:4', name: '模板', type: 'ssh', isTemplate: true, options: { host: 'x' } },
    ]
    const ps = new ProfilesService(profiles)
    const mgr = new PeerSessionManager(makeInjector(ps, new SSHMultiplexerService()))
    const list = await mgr.list()

    check('只列出有主机的 ssh profile', list.length === 2, list.map(p => p.id).join(','))
    check('连接键为 user@host:port', list[0].key === 'alice@10.0.0.5:2222', list[0].key)
    check('缺省端口补 22 且主机小写',
        list[1].key === 'test.example.com:22', list[1].key)
    check('展示名取 profile 名', list[0].name === '生产机', list[0].name)
}

// ---------- 2. 建连 / 复用 / 释放 ----------
async function testAcquire () {
    const ps = new ProfilesService([
        { id: 'ssh:1', name: '生产机', type: 'ssh', options: { host: '10.0.0.5', user: 'alice', port: 2222 } },
    ])
    const mux = new SSHMultiplexerService()
    const mgr = new PeerSessionManager(makeInjector(ps, mux))
    const list = await mgr.list()

    createdSessions.length = 0
    destroyedSessions.length = 0
    const conn = await mgr.acquire(list[0])
    check('建连成功并缓存', conn.key === 'alice@10.0.0.5:2222' && !!conn.fs, conn.key)
    check('自己建的连接标记为 owned', conn.owned === true)
    check('借用的假标签页具备必需成员',
        !!lastFakeTab && typeof lastFakeTab.write === 'function' &&
        typeof lastFakeTab.attachSessionHandler === 'function' &&
        lastFakeTab.translate.instant('x') === 'x',
        lastFakeTab ? Object.keys(lastFakeTab).join(',') : 'null')
    check('重复 acquire 不重复建连', (await mgr.acquire(list[0])) === conn)

    mgr.disposeAll()
    check('释放时销毁自己建的会话', destroyedSessions.length === 1 && destroyedSessions[0] === '10.0.0.5',
        destroyedSessions.join(','))

    // 复用已有会话：不建新连接，也不许销毁别人的连接
    reuseSession = makeSession({ options: { host: 'shared', user: 'bob', port: 22 } })
    destroyedSessions.length = 0
    const ps2 = new ProfilesService([
        { id: 'ssh:9', name: '共享', type: 'ssh', options: { host: 'shared', user: 'bob' } },
    ])
    const mgr2 = new PeerSessionManager(makeInjector(ps2, new SSHMultiplexerService()))
    const conn2 = await mgr2.acquire((await mgr2.list())[0])
    check('复用已有会话时 owned=false', conn2.owned === false)
    mgr2.disposeAll()
    check('释放不销毁复用的会话', destroyedSessions.length === 0, destroyedSessions.join(','))
    reuseSession = null
}

// ---------- 3. 传输矩阵 ----------
function remoteFs (name, tree) {
    const calls = { upload: [], download: [], pipe: [], mkdir: [] }
    const fsApi = {
        name,
        calls,
        connect: async () => undefined,
        readdir: async dir => (tree[dir] ?? []),
        exists: async p => Object.prototype.hasOwnProperty.call(tree, p) || Object.values(tree).some(l => l.some(e => e.fullPath === p)),
        mkdir: async p => { calls.mkdir.push(p) },
        uploadFile: async (src, dst, onProgress) => {
            calls.upload.push([src, dst])
            onProgress(10, 10)
        },
        downloadFile: async (src, dst, onProgress) => {
            calls.download.push([src, dst])
            onProgress(10, 10)
        },
        copyFileTo: async (peer, src, dst, onProgress) => {
            calls.pipe.push([peer.name, src, dst])
            onProgress(10, 10)
        },
    }
    return fsApi
}

function makeComponent (overrides) {
    const comp = Object.create(SftpExplorerComponent.prototype)
    // srcIsPeer 是只读 getter，靠 srcId 控制
    const srcIsPeer = !!overrides.srcIsPeer
    delete overrides.srcIsPeer
    Object.assign(comp, {
        tasks: [],
        destroyed: false,
        notifications: new NotificationsService(),
        refreshView: () => undefined,
        refresh: async () => undefined,
        leftPath: '/left',
        remotePath: '/right',
        leftEntries: [],
        remoteEntries: [],
        leftSel: new Set(),
        remoteSel: new Set(),
        srcId: srcIsPeer ? 'peer:test' : '__local__',
        peerConn: null,
        connKey: 'alice@right:22',
        hostLabel: 'alice@right',
    }, overrides)
    return comp
}

async function testTransfers () {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfe-peer-'))
    fs.writeFileSync(path.join(tmp, 'hello.txt'), 'hello world')

    const right = remoteFs('right', { '/right': [] })
    const peer = remoteFs('peer', {
        '/peer': [{ name: 'a.txt', fullPath: '/peer/a.txt', isDirectory: false, isSymlink: false, size: 10, modified: null, mode: 0 }],
    })

    // A. 本机 → 右侧远程
    {
        right.calls.upload.length = 0
        const comp = makeComponent({ remote: right, leftPath: tmp })
        const entries = await listLocal(tmp)
        await comp.transferEntries('local', 'remote', entries)
        const hit = right.calls.upload.find(c => c[1] === '/right/hello.txt')
        check('本机 → 右侧主机 走 uploadFile', !!hit, hit ? hit.join(' → ') : '无')
    }

    // B. 左侧主机 → 右侧主机（主机间直传）
    {
        right.calls.pipe.length = 0
        const comp = makeComponent({
            remote: right,
            srcIsPeer: true,
            peerConn: { key: 'bob@peer:22', label: 'bob@peer', user: 'bob', fs: peer },
            leftPath: '/peer',
        })
        const peerEntries = await comp['endpoint']('local').fs.readdir('/peer')
        await comp.transferEntries('local', 'remote', peerEntries)
        const hit = peer.calls.pipe.find(c => c[1] === '/peer/a.txt' && c[2] === '/right/a.txt')
        check('主机间直传走 copyFileTo（不落本地）', !!hit, hit ? hit.join(' | ') : '无')
    }

    // C. 右侧主机 → 左侧主机
    {
        right.calls.pipe.length = 0
        const comp = makeComponent({
            remote: right,
            srcIsPeer: true,
            peerConn: { key: 'bob@peer:22', label: 'bob@peer', user: 'bob', fs: peer },
            leftPath: '/peer',
            remotePath: '/peer',
        })
        right.readdir = async () => [{ name: 'b.txt', fullPath: '/peer/b.txt', isDirectory: false, isSymlink: false, size: 10, modified: null, mode: 0 }]
        await comp.transferEntries('remote', 'local', await right.readdir('/peer'))
        check('右侧主机 → 左侧主机 走反向 copyFileTo', right.calls.pipe.length === 1 && right.calls.pipe[0][0] === 'peer' && right.calls.pipe[0][2] === '/peer/b.txt',
            JSON.stringify(right.calls.pipe))
    }

    // D. 左侧主机 → 右侧主机（单文件）
    {
        peer.calls.pipe.length = 0
        const comp = makeComponent({
            remote: right,
            srcIsPeer: true,
            peerConn: { key: 'bob@peer:22', label: 'bob@peer', user: 'bob', fs: peer },
            leftPath: '/peer',
        })
        const entry = { name: 'c.txt', fullPath: '/peer/c.txt', isDirectory: false, isSymlink: false, size: 10, modified: null, mode: 0 }
        await comp.transferEntries('local', 'remote', [entry])
        check('左侧主机 → 右侧主机 单文件直传',
            peer.calls.pipe.length === 1 && peer.calls.pipe[0][2] === '/right/c.txt', JSON.stringify(peer.calls.pipe))
    }

    // E. 同一主机同一目录：拒绝，避免自我截断
    {
        const before = right.calls.pipe.length
        const comp = makeComponent({
            remote: right,
            srcIsPeer: true,
            peerConn: { key: 'alice@right:22', label: 'alice@right', user: 'alice', fs: right },
            leftPath: '/right',
            remotePath: '/right',
        })
        await comp.transferEntries('local', 'remote', [{ name: 'a.txt', fullPath: '/right/a.txt', isDirectory: false, isSymlink: false, size: 1, modified: null, mode: 0 }])
        check('同一主机同一目录被拒绝', right.calls.pipe.length === before && comp.notifications.errors.length === 1,
            comp.notifications.errors.join(' / '))
    }

    // F. 目录递归 + 进度总量
    {
        const localDir = path.join(tmp, 'sub')
        fs.mkdirSync(localDir)
        fs.writeFileSync(path.join(localDir, 'x.txt'), '12345')
        right.calls.upload.length = 0
        const comp = makeComponent({ remote: right, leftPath: tmp })
        const entries = (await listLocal(tmp)).filter(e => e.name === 'sub')
        await comp.transferEntries('local', 'remote', entries)
        check('目录递归创建并上传子文件',
            right.calls.mkdir.includes('/right/sub') && right.calls.upload.some(c => c[1] === '/right/sub/x.txt'),
            `mkdir=${right.calls.mkdir.join(',')} upload=${right.calls.upload.map(c => c[1]).join(',')}`)
        const task = comp.tasks[comp.tasks.length - 1]
        check('任务完成后进度为 100%', task.status === 'done' && comp.taskPercent(task) === 100, `${task.status}/${comp.taskPercent(task)}`)
    }

    try {
        fs.rmSync(tmp, { recursive: true, force: true })
    } catch {
        // ignore
    }
}

async function main () {
    await testList()
    await testAcquire()
    await testTransfers()
    console.log('')
    console.log(`左侧远程主机测试：${pass} 项通过，${fail} 项失败`)
    process.exit(fail ? 1 : 0)
}

main().catch(e => {
    console.error('测试异常：', e)
    process.exit(1)
})
