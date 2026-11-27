/**
 * 历史记录模块离线测试。
 * 用临时 APPDATA 目录隔离，不碰真实的 Tabby 配置。
 * 用法：node tools/history-test.js [dist]
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const target = path.resolve(process.argv[2] || 'dist')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfe-hist-'))
const appData = path.join(root, 'AppData', 'Roaming')
const tabbyDir = path.join(appData, 'tabby')
fs.mkdirSync(tabbyDir, { recursive: true })
process.env.APPDATA = appData

let pass = 0
let fail = 0
function check (label, ok, detail) {
    if (ok) {
        pass++
        console.log(`PASS  ${label}${detail ? '  [' + detail + ']' : ''}`)
    } else {
        fail++
        console.log(`FAIL  ${label}${detail ? '  [' + detail + ']' : ''}`)
    }
}

const historyModule = path.join(target, 'sftp', 'history.js')
let h = require(historyModule)

// ---------- 连接标识 ----------
check('connectionKey 含 用户/主机/端口',
    h.connectionKey({ profile: { options: { user: 'alice', host: '10.0.0.5', port: 2222 } } }) === 'alice@10.0.0.5:2222',
    h.connectionKey({ profile: { options: { user: 'alice', host: '10.0.0.5', port: 2222 } } }))
check('connectionKey 缺省端口 22 且主机小写',
    h.connectionKey({ profile: { options: { host: 'Example.COM' } } }) === 'example.com:22')
check('connectionKey 无 host 用 profile 名',
    h.connectionKey({ profile: { name: 'my-profile' } }) === 'profile:my-profile')
check('connectionKey 空输入返回空串', h.connectionKey(null) === '')

// ---------- 路径规范化 ----------
check('normalizeLocalPath 去尾部反斜杠', h.normalizeLocalPath('C:\\work\\a\\') === 'C:\\work\\a')
check('normalizeLocalPath 保留盘符根', h.normalizeLocalPath('d:\\') === 'D:\\')
check('normalizeRemotePath 去尾部斜杠', h.normalizeRemotePath('/var/www/') === '/var/www')
check('normalizeRemotePath 根目录保持 /', h.normalizeRemotePath('///') === '/')

// ---------- 记录与召回 ----------
const KEY = 'alice@h:22'
const store = new h.HistoryStore()
store.remember(KEY, 'local', 'C:\\work\\a')
store.remember(KEY, 'remote', '/var/www/')
check('记住本地路径', store.get(KEY).local === 'C:\\work\\a', store.get(KEY).local)
check('记住远程路径（已规范化）', store.get(KEY).remote === '/var/www', store.get(KEY).remote)
check('updatedAt 已写入', typeof store.get(KEY).updatedAt === 'number')

store.remember(KEY, 'remote', '/etc')
store.remember(KEY, 'remote', '/var/www')
const rec = store.recents(KEY, 'remote')
check('recents 去重且最近置顶',
    rec[0] === '/var/www' && rec.length === 2, rec.join(' | '))

check('无历史连接返回空对象', JSON.stringify(store.get('nobody@x:22')) === '{}')

// ---------- 落盘 ----------
store.flush()
const file = path.join(tabbyDir, 'sftp-explorer-history.json')
check('历史文件已落盘', fs.existsSync(file), file)
const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
check('落盘内容含该连接', !!onDisk.connections && !!onDisk.connections[KEY])

// ---------- 模拟 Tabby 重启 ----------
delete require.cache[require.resolve(historyModule)]
h = require(historyModule)
const store2 = new h.HistoryStore()
check('重启后本地路径收敛到全局键（不跟随连接）',
    store2.get(h.SHARED_LOCAL_KEY).local === 'C:\\work\\a', store2.get(h.SHARED_LOCAL_KEY).local)
check('重启后读到远程路径', store2.get(KEY).remote === '/var/www', store2.get(KEY).remote)
check('重启后历史列表仍在', store2.recents(KEY, 'remote').length === 2,
    store2.recents(KEY, 'remote').join(' | '))

// ---------- 多连接隔离 ----------
store2.remember('bob@h:2222', 'remote', '/srv/app')
check('不同 IP/端口互不干扰',
    store2.get(KEY).remote === '/var/www' && store2.get('bob@h:2222').remote === '/srv/app',
    `${store2.get(KEY).remote} / ${store2.get('bob@h:2222').remote}`)
store2.flush()

// ---------- 合并写入：不覆盖其它窗口已写的内容 ----------
const before = JSON.parse(fs.readFileSync(file, 'utf8'))
const beforeKeys = Object.keys(before.connections).sort()
check('落盘保留两个连接与全局本地键',
    !!before.connections[KEY] && !!before.connections['bob@h:2222'] && !!before.connections[h.SHARED_LOCAL_KEY],
    beforeKeys.join(','))

// 模拟另一个 Tabby 窗口往磁盘写了第三个连接
const external = JSON.parse(fs.readFileSync(file, 'utf8'))
external.connections['carol@h:22'] = { local: 'C:\\c', remote: '/home/carol', updatedAt: Date.now() }
fs.writeFileSync(file, JSON.stringify(external, null, 2), 'utf8')

// 当前实例再写自己的数据，不应把 carol 抹掉
store2.remember('bob@h:2222', 'remote', '/srv/new')
store2.flush()
const merged = JSON.parse(fs.readFileSync(file, 'utf8'))
check('flush 保留外部写入的连接',
    !!merged.connections['carol@h:22'], Object.keys(merged.connections).join(','))
check('flush 自己的改动也已写入',
    merged.connections['bob@h:2222'].remote === '/srv/new', merged.connections['bob@h:2222'].remote)

// ---------- 删除 ----------
store2.forget('bob@h:2222')
store2.flush()
delete require.cache[require.resolve(historyModule)]
h = require(historyModule)
const store3 = new h.HistoryStore()
check('forget 后重启不再出现', JSON.stringify(store3.get('bob@h:2222')) === '{}',
    JSON.stringify(store3.get('bob@h:2222')))
check('forget 不影响其它连接', store3.get(KEY).remote === '/var/www', store3.get(KEY).remote)

// ---------- 损坏文件容错 ----------
fs.writeFileSync(file, '{ this is not json', 'utf8')
delete require.cache[require.resolve(historyModule)]
h = require(historyModule)
let brokeOk = false
try {
    const store4 = new h.HistoryStore()
    brokeOk = JSON.stringify(store4.get(KEY)) === '{}'
} catch (e) {
    brokeOk = false
}
check('历史文件损坏时安全降级为空历史', brokeOk)

// 清理临时目录
try {
    fs.rmSync(root, { recursive: true, force: true })
} catch {
    // 忽略
}

console.log('')
console.log(`历史记录测试：${pass} 项通过，${fail} 项失败`)
process.exit(fail ? 1 : 0)
