/* 远端 home 目录解析逻辑的单元测试（Linux / macOS / 兜底）。
 * 用法: node tools/home-test.js <dist目录>
 */
const path = require('path')
const Module = require('module')
const origLoad = Module._load

const target = path.resolve(process.argv[2] || 'dist')

Module._load = function (request) {
    if (request === 'tabby-core' || request === 'tabby-terminal') {
        return {}
    }
    return origLoad.apply(this, arguments)
}

const { RemoteFs } = require(path.join(target, 'sftp/remote.js'))

/**
 * 构造假会话：
 *  - existingDirs：readdir 能成功的目录
 *  - passwd：/etc/passwd 的内容（null 表示读不到）
 */
function makeSession (existingDirs, passwd = null) {
    const sftp = {
        readdir: async (p) => {
            if (existingDirs.includes(p)) {
                return []
            }
            throw new Error(`No such file: ${p}`)
        },
        open: async (p) => {
            if (p !== '/etc/passwd' || !passwd) {
                throw new Error(`No such file: ${p}`)
            }
            let sent = false
            return {
                read: async () => {
                    if (sent) {
                        return new Uint8Array(0)
                    }
                    sent = true
                    return Buffer.from(passwd, 'utf8')
                },
                close: async () => {},
            }
        },
    }
    return { open: true, openSFTP: async () => sftp }
}

const LINUX_PASSWD = [
    'root:x:0:0:root:/root:/bin/bash',
    'daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin',
    'alice:x:1000:1000:Alice:/home/alice:/bin/bash',
].join('\n')

const MAC_PASSWD = [
    'nobody:*:-2:-2:Unprivileged User:/var/empty:/usr/bin/false',
    'root:*:0:0:System Administrator:/var/root:/bin/sh',
    'alice:*:501:20:Alice:/Users/alice:/bin/zsh',
].join('\n')

const cases = [
    {
        name: 'Linux root → /root',
        dirs: ['/root', '/home', '/home/alice'], passwd: LINUX_PASSWD, user: 'root', expect: '/root',
    },
    {
        name: 'Linux 普通用户 → /home/<user>',
        dirs: ['/root', '/home', '/home/alice'], passwd: LINUX_PASSWD, user: 'alice', expect: '/home/alice',
    },
    {
        name: 'macOS 普通用户 → /Users/<user>',
        dirs: ['/Users/alice', '/Users', '/home'], passwd: MAC_PASSWD, user: 'alice', expect: '/Users/alice',
    },
    {
        name: 'macOS root → /var/root',
        dirs: ['/var/root', '/home'], passwd: MAC_PASSWD, user: 'root', expect: '/var/root',
    },
    {
        name: 'macOS 读不到 passwd 也能命中 /Users',
        dirs: ['/Users/alice', '/home'], passwd: null, user: 'alice', expect: '/Users/alice',
    },
    {
        name: 'passwd 自定义 home → 直接用',
        dirs: ['/export/home/alice'], passwd: 'alice:x:1000:1000::/export/home/alice:/bin/sh', user: 'alice', expect: '/export/home/alice',
    },
    {
        name: 'passwd 里的目录不存在 → 回落探测',
        dirs: ['/Users/alice'], passwd: 'alice:*:501:20::/gone/alice:/bin/zsh', user: 'alice', expect: '/Users/alice',
    },
    {
        name: '只有 /home → /home',
        dirs: ['/home'], passwd: null, user: 'bob', expect: '/home',
    },
    {
        name: '服务器支持 ~ 展开 → ~',
        dirs: ['~'], passwd: null, user: 'bob', expect: '~',
    },
    {
        name: '什么都没有 → /',
        dirs: [], passwd: null, user: 'bob', expect: '/',
    },
]

async function main () {
    const results = []
    for (const c of cases) {
        const fs = new RemoteFs(makeSession(c.dirs, c.passwd))
        let got
        try {
            got = await fs.resolveHome(c.user)
        } catch (e) {
            got = `throw: ${e.message}`
        }
        results.push([c.name, got === c.expect, `得到 ${got} / 期望 ${c.expect}`])
    }

    const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n)
    for (const [name, ok, detail] of results) {
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${pad(name, 32)} ${detail}`)
    }
    const failed = results.filter(r => !r[1]).length
    console.log(`\n${results.length - failed}/${results.length} 通过`)
    process.exit(failed ? 1 : 0)
}

main()
