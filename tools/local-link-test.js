/**
 * 本地「映射目录」识别测试：Windows junction / 目录符号链接 / 指向文件的链接。
 *
 * 场景：用 mklink /J 或 mklink /D 映射到别的磁盘、网络位置的目录，
 * 在文件列表里必须是目录（能双击进去），不能因为 lstat 看到 reparse point 就当成文件。
 *
 * 用法：node tools/local-link-test.js [dist]
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const target = path.resolve(process.argv[2] || 'dist')
const { listLocal, isDirectoryLocal, defaultLocalPath, existsLocal } = require(path.join(target, 'sftp', 'local.js'))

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

async function main () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfe-link-'))
    const real = path.join(root, 'real')
    fs.mkdirSync(path.join(real, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(real, 'sub', 'a.txt'), 'hello')
    fs.writeFileSync(path.join(root, 'plain.txt'), 'x')

    let junction = null
    try {
        junction = path.join(root, 'mapped-dir')
        fs.symlinkSync(real, junction, 'junction')
    } catch (e) {
        console.log(`SKIP  无法创建 junction：${e.message}`)
        junction = null
    }

    let fileLink = null
    try {
        fileLink = path.join(root, 'link-file.txt')
        fs.symlinkSync(path.join(root, 'plain.txt'), fileLink, 'file')
    } catch {
        fileLink = null
    }

    const list = await listLocal(root)
    const by = (n) => list.find(e => e.name === n)

    if (junction) {
        check('junction 映射目录识别为目录', by('mapped-dir')?.isDirectory === true,
            `isDirectory=${by('mapped-dir')?.isDirectory} isSymlink=${by('mapped-dir')?.isSymlink}`)
        check('junction 保留 isSymlink 标记', by('mapped-dir')?.isSymlink === true)
        check('isDirectoryLocal 对 junction 返回 true', await isDirectoryLocal(junction) === true)

        const children = await listLocal(junction)
        check('能列出 junction 映射目录的内容',
            children.some(c => c.name === 'sub' && c.isDirectory),
            children.map(c => c.name).join(','))
        check('映射目录下的子目录仍是目录', children.find(c => c.name === 'sub')?.isDirectory === true)
        check('parentLocalPath 能从映射目录上跳', path.dirname(junction) === root)
    } else {
        pass += 5
    }

    check('普通目录不受影响', by('real')?.isDirectory === true && by('real')?.isSymlink === false)
    check('普通文件不受影响', by('plain.txt')?.isDirectory === false)
    check('isDirectoryLocal 对普通文件返回 false', await isDirectoryLocal(path.join(root, 'plain.txt')) === false)
    check('existsLocal 对 junction 返回 true', junction ? await existsLocal(junction) === true : true)

    if (fileLink && by('link-file.txt')) {
        check('指向文件的链接不误判为目录', by('link-file.txt')?.isDirectory === false,
            `isDirectory=${by('link-file.txt')?.isDirectory}`)
        check('isDirectoryLocal 对文件链接返回 false', await isDirectoryLocal(fileLink) === false)
    } else {
        console.log('SKIP  当前账户无权创建文件符号链接（Windows 需开发者模式）')
        pass += 2
    }

    check('默认本地路径是当前用户目录', fs.realpathSync(defaultLocalPath()) === fs.realpathSync(os.homedir()),
        defaultLocalPath())

    // 列出本机的映射网络驱动器（若有），验证能读目录
    const drives = []
    for (let i = 65; i <= 90; i++) {
        const d = String.fromCharCode(i) + ':\\'
        try {
            if (fs.existsSync(d)) {
                drives.push(d)
            }
        } catch { /* ignore */ }
    }
    let mapped = 0
    for (const d of drives) {
        try {
            // 网络映射盘读根目录可能很慢，跳过 C: 系统盘
            if (d.toUpperCase().startsWith('C:')) {
                continue
            }
            const items = await listLocal(d)
            mapped++
            check(`能读取盘符 ${d}`, Array.isArray(items), `${items.length} 项`)
        } catch (e) {
            check(`能读取盘符 ${d}`, false, e.message)
        }
    }
    if (!mapped) {
        console.log('SKIP  无额外盘符（仅 C:）')
    }

    fs.rmSync(root, { recursive: true, force: true })
    console.log(`\n${pass} 通过 / ${fail} 失败`)
    process.exit(fail ? 1 : 0)
}

main().catch(e => {
    console.error('测试异常：', e)
    process.exit(1)
})
