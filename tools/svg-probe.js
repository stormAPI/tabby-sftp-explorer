/**
 * 探查 JIT 编译后组件定义的常量池（consts）里 SVG 属性是否还在。
 * 用法：node tools/svg-probe.js [dist]
 */
const path = require('path')
const Module = require('module')

require('core-js/proposals/reflect-metadata')
require('@angular/compiler')

const root = path.join(__dirname, '..', 'node_modules')
const origLoad = Module._load

class Stub { }
const tabbyCore = {
    NotificationsService: Stub, PlatformService: Stub, LogService: Stub,
    ConfigService: Stub, HotkeysService: Stub, BaseSession: Stub,
    TabContextMenuItemProvider: Stub,
}
const tabbyTerminal = { TerminalDecorator: Stub, BaseTerminalTabComponent: Stub }

Module._load = function (request) {
    if (request === 'tabby-core') {
        return tabbyCore
    }
    if (request === 'tabby-terminal') {
        return tabbyTerminal
    }
    if (request.startsWith('@angular/')) {
        return origLoad.call(this, request, { paths: [root] }, false)
    }
    return origLoad.apply(this, arguments)
}

const target = path.resolve(process.argv[2] || 'dist')

const mod = require(path.join(target, 'sftp', 'explorer.component.js'))
const Cmp = mod.SftpExplorerComponent
const def = Cmp.ɵcmp

if (!def) {
    console.error('组件尚未编译（ɵcmp 不存在）')
    process.exit(1)
}

console.log('consts 数量:', def.consts.length)
let found = 0
def.consts.forEach((c, i) => {
    if (!Array.isArray(c) || !c.length) {
        return
    }
    const joined = JSON.stringify(c)
    if (joined.indexOf('svg') >= 0 || joined.indexOf('width') >= 0 || joined.indexOf('viewBox') >= 0) {
        found++
        if (found <= 6) {
            console.log(`[consts ${i}] ${joined.slice(0, 260)}`)
        }
    }
})
console.log('含 svg/width/viewBox 的常量数组:', found)

// 模板函数里引用的 attr 索引
const tplSrc = def.template.toString()
console.log('\n模板函数前 600 字符:')
console.log(tplSrc.slice(0, 600))
