/**
 * 远程符号链接目录（映射目录）解析逻辑的离线测试。
 *
 * 背景：SFTP 的 readdir 只告诉我们「这项是链接」，不给目标类型，
 * 于是指向目录的链接会被当成文件（双击变下载）。这里覆盖两种服务器实现：
 *   follow   —— stat 跟随链接，直接返回目录
 *   nofollow —— stat 仍返回 Symlink，需要 readdir 探测
 *
 * 用法：node tools/link-test.js [dist]
 */
const path = require('path')
const Module = require('module')

const target = path.resolve(process.argv[2] || 'dist')
const origLoad = Module._load

Module._load = function (request) {
    if (request === 'tabby-core' || request === 'tabby-terminal') {
        return {}
    }
    return origLoad.apply(this, arguments)
}

const { RemoteFs } = require(path.join(target, 'sftp', 'remote.js'))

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

/**
 * @param mode 'follow' | 'nofollow' —— stat 是否跟随链接
 * @param kinds 路径 → 'dir' | 'file' | 'linkdir' | 'linkfile' | 'broken'
 */
function makeSession (mode, kinds) {
    const calls = { unlink: [], rmdir: [], readdir: [], stat: [] }
    const toEntry = (p) => ({
        name: path.posix.basename(p),
        fullPath: p,
        isDirectory: kinds[p] === 'dir',
        isSymlink: kinds[p] === 'linkdir' || kinds[p] === 'linkfile' || kinds[p] === 'broken',
        size: kinds[p] === 'file' || kinds[p] === 'linkfile' ? 128 : 0,
        modified: new Date(0),
        mode: 0,
    })

    const sftp = {
        readdir: async (p) => {
            calls.readdir.push(p)
            const kind = kinds[p]
            if (!kind || kind === 'file' || kind === 'linkfile' || kind === 'broken') {
                throw new Error(`No such directory: ${p}`)
            }
            // 列出直接子项（链接目录也能列出，模拟真实的挂载/映射目录）
            return Object.keys(kinds)
                .filter(k => k !== p && path.posix.dirname(k) === p)
                .map(toEntry)
        },
        stat: async (p) => {
            calls.stat.push(p)
            const kind = kinds[p]
            if (!kind || kind === 'broken') {
                throw new Error(`No such file: ${p}`)
            }
            if (kind === 'linkdir') {
                if (mode === 'follow') {
                    return { isDirectory: true, isSymlink: false, size: 0 }
                }
                return { isDirectory: false, isSymlink: true, size: 0 }
            }
            if (kind === 'linkfile') {
                if (mode === 'follow') {
                    return { isDirectory: false, isSymlink: false, size: 128 }
                }
                return { isDirectory: false, isSymlink: true, size: 128 }
            }
            return { isDirectory: kind === 'dir', isSymlink: false, size: kind === 'file' ? 128 : 0 }
        },
        unlink: async (p) => { calls.unlink.push(p) },
        rmdir: async (p) => { calls.rmdir.push(p) },
        mkdir: async () => undefined,
        rename: async () => undefined,
    }

    return {
        session: { open: true, openSFTP: async () => sftp },
        calls,
    }
}

/**
 * 双击行为的组件级测试：一个被标成「文件」的映射目录，双击必须进入目录而不是下载。
 */
async function testOpenEntry () {
    // 组件需要真实的 @angular/core（装饰器），tabby-* 用桩件
    require('core-js/proposals/reflect-metadata')
    const core = require('@angular/core')
    Module._load = function (request) {
        if (request === '@angular/core') {
            return core
        }
        if (request === '@angular/common') {
            return { CommonModule: class CommonModule { } }
        }
        if (request === 'tabby-core') {
            return {
                NotificationsService: class { }, PlatformService: class { }, LogService: class { },
                ConfigService: class { }, HotkeysService: class { }, BaseSession: class { },
                TabContextMenuItemProvider: class { },
            }
        }
        if (request === 'tabby-terminal') {
            return { TerminalDecorator: class { }, BaseTerminalTabComponent: class { } }
        }
        return origLoad.apply(this, arguments)
    }

    const { SftpExplorerComponent } = require(path.join(target, 'sftp', 'explorer.component.js'))
    const proto = SftpExplorerComponent.prototype

    const makeFake = (targetIsDir) => {
        const calls = { nav: [], down: 0, up: 0 }
        return {
            calls,
            remote: { isDirectoryPath: async () => targetIsDir },
            navigate: async (side, p) => { calls.nav.push([side, p]) },
            transferEntries: async (src, dst) => { (dst === 'local' ? calls.down++ : calls.up++) },
        }
    }

    const dirEntry = (symlink) => ({
        name: 'mapped', fullPath: '/base/mapped', isDirectory: false, isSymlink: symlink, size: 0, modified: null, mode: 0o40755,
    })

    {
        const fake = makeFake(true)
        await proto.openEntry.call(fake, 'remote', dirEntry(true))
        check('远程双击映射目录 → 进入目录', fake.calls.nav.length === 1 && fake.calls.nav[0][1] === '/base/mapped' && fake.calls.down === 0,
            `nav=${JSON.stringify(fake.calls.nav)} down=${fake.calls.down}`)
    }
    {
        const fake = makeFake(false)
        await proto.openEntry.call(fake, 'remote', dirEntry(false))
        check('远程双击普通文件 → 下载', fake.calls.down === 1 && fake.calls.nav.length === 0)
    }
    {
        // 类型完全标错的目录（非链接）也要能进
        const fake = makeFake(true)
        await proto.openEntry.call(fake, 'remote', dirEntry(false))
        check('远程类型误判的目录也能进入', fake.calls.nav.length === 1 && fake.calls.down === 0)
    }
    {
        const { isDirectoryLocal } = require(path.join(target, 'sftp', 'local.js'))
        const os = require('os')
        const fsx = require('fs')
        const root = fsx.mkdtempSync(path.join(os.tmpdir(), 'sfe-open-'))
        fsx.mkdirSync(path.join(root, 'real'))
        fsx.writeFileSync(path.join(root, 'file.txt'), 'x')
        try {
            fsx.symlinkSync(path.join(root, 'real'), path.join(root, 'mapped'), 'junction')
        } catch { /* 跳过 */ }

        if (fsx.existsSync(path.join(root, 'mapped'))) {
            const fake = { calls: { nav: [], up: 0 }, remote: {}, navigate: async (s, p) => fake.calls.nav.push([s, p]), transferEntries: async () => fake.calls.up++ }
            await proto.openEntry.call(fake, 'local', { name: 'mapped', fullPath: path.join(root, 'mapped'), isDirectory: true, isSymlink: true, size: 0, modified: null, mode: 0 })
            check('本地双击 junction 目录 → 进入', fake.calls.nav.length === 1 && fake.calls.up === 0)

            const fake2 = { calls: { nav: [], up: 0 }, remote: {}, navigate: async (s, p) => fake2.calls.nav.push([s, p]), transferEntries: async () => fake2.calls.up++ }
            await proto.openEntry.call(fake2, 'local', { name: 'file.txt', fullPath: path.join(root, 'file.txt'), isDirectory: false, isSymlink: false, size: 1, modified: null, mode: 0 })
            check('本地双击普通文件 → 上传', fake2.calls.up === 1 && fake2.calls.nav.length === 0)
        }
        fsx.rmSync(root, { recursive: true, force: true })
        void isDirectoryLocal
    }
}

async function main () {
    for (const mode of ['follow', 'nofollow']) {
        const kinds = {
            '/base': 'dir',
            '/base/real': 'dir',
            '/base/file.txt': 'file',
            '/base/data': 'linkdir',      // 映射到别处的目录
            '/base/alias.txt': 'linkfile', // 指向文件的链接
            '/base/broken': 'broken',      // 断链
        }
        const { session } = makeSession(mode, kinds)
        const fs = new RemoteFs(session)
        const list = await fs.readdir('/base')
        const by = (n) => list.find(e => e.name === n)

        check(`[${mode}] 指向目录的链接识别为目录`, by('data').isDirectory === true,
            `isDirectory=${by('data').isDirectory} isSymlink=${by('data').isSymlink}`)
        check(`[${mode}] 链接仍保留 isSymlink 标记`, by('data').isSymlink === true)
        check(`[${mode}] 普通目录不受影响`, by('real').isDirectory === true && by('real').isSymlink === false)
        check(`[${mode}] 普通文件仍为文件`, by('file.txt').isDirectory === false, `size=${by('file.txt').size}`)
        check(`[${mode}] 指向文件的链接保持文件`, by('alias.txt').isDirectory === false)
        check(`[${mode}] 断链不抛错且保持文件`, by('broken').isDirectory === false)

        check(`[${mode}] isDirectoryPath 对链接目录返回 true`, await fs.isDirectoryPath('/base/data') === true)
        check(`[${mode}] isDirectoryPath 对链接文件返回 false`, await fs.isDirectoryPath('/base/alias.txt') === false)
        check(`[${mode}] isDirectoryPath 对普通文件返回 false`, await fs.isDirectoryPath('/base/file.txt') === false)
    }

    // 删除链接目录：只能删链接本身，绝不能递归删到目标
    {
        const kinds = { '/base': 'dir', '/base/data': 'linkdir', '/base/data/keep.txt': 'file' }
        const { session, calls } = makeSession('nofollow', kinds)
        const fs = new RemoteFs(session)
        const list = await fs.readdir('/base')
        const entry = list.find(e => e.name === 'data')
        const readsBeforeRemove = calls.readdir.length
        await fs.remove(entry)
        check('删除链接目录只 unlink，不递归',
            calls.unlink.length === 1 && calls.unlink[0] === '/base/data' && calls.rmdir.length === 0,
            `unlink=${JSON.stringify(calls.unlink)} rmdir=${JSON.stringify(calls.rmdir)}`)
        check('删除链接目录时不再读取目标内容', calls.readdir.length === readsBeforeRemove,
            `readdir 次数 ${readsBeforeRemove} → ${calls.readdir.length}`)
    }

    // 真目录仍要递归删除
    {
        const kinds = { '/base': 'dir', '/base/real': 'dir', '/base/real/a.txt': 'file' }
        const { session, calls } = makeSession('follow', kinds)
        const fs = new RemoteFs(session)
        const list = await fs.readdir('/base')
        await fs.remove(list.find(e => e.name === 'real'))
        check('真目录仍然递归删除',
            calls.unlink.includes('/base/real/a.txt') && calls.rmdir.includes('/base/real'),
            `unlink=${JSON.stringify(calls.unlink)} rmdir=${JSON.stringify(calls.rmdir)}`)
    }

    // 大量链接不应阻塞（并发上限内完成）
    {
        const kinds = { '/base': 'dir' }
        for (let i = 0; i < 30; i++) {
            kinds[`/base/l${i}`] = 'linkdir'
        }
        const { session } = makeSession('nofollow', kinds)
        const fs = new RemoteFs(session)
        const t0 = Date.now()
        const list = await fs.readdir('/base')
        const dirs = list.filter(e => e.isDirectory).length
        check('30 个链接全部解析为目录', dirs === 30, `${dirs} 个，耗时 ${Date.now() - t0}ms`)
    }

    await testOpenEntry()

    console.log(`\n${pass} 通过 / ${fail} 失败`)
    process.exit(fail ? 1 : 0)
}

main().catch(e => {
    console.error('测试异常：', e)
    process.exit(1)
})
