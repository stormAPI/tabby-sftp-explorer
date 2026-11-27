/* 用真实的 @angular/core 验证插件 provider 能否被 DI 解析。
 * 用法: node tools/di-test.js <dist目录>
 * 不依赖 DOM，只验 DI 元数据（design:paramtypes）是否齐全。
 */
require('core-js/proposals/reflect-metadata')
require('@angular/compiler')

const path = require('path')
const Module = require('module')
const origLoad = Module._load

const target = path.resolve(process.argv[2] || 'dist')

// ---- 模拟宿主模块（tabby-core / tabby-terminal）----
class NotificationsService { notice () {} info () {} error () {} }
class PlatformService { popupContextMenu () {} }
class LogService { create () { return { info () {}, warn () {}, error () {}, debug () {} } } }
class ConfigService {}
class HotkeysService {}
class BaseSession { }
class TabContextMenuItemProvider { }
class TerminalDecorator { attach () {} detach () {} }
class BaseTerminalTabComponent { }

Module._load = function (request) {
    if (request === 'tabby-core') {
        return { NotificationsService, PlatformService, LogService, ConfigService, HotkeysService, BaseSession, TabContextMenuItemProvider }
    }
    if (request === 'tabby-terminal') {
        return { TerminalDecorator, BaseTerminalTabComponent }
    }
    // 强制所有 @angular/* 都用工程内的同一份副本。
    // 插件目录（%APPDATA%\tabby\plugins\node_modules）里可能残留别的版本，
    // 直接 require 会出现双实例，DI 报 NG0203，与真实运行环境不符（真实环境由 Tabby 桥接）。
    if (request === '@angular/core' || request === '@angular/common' || request === '@angular/compiler') {
        return origLoad.call(this, request, { paths: [path.join(__dirname, '..', 'node_modules')] }, false)
    }
    return origLoad.apply(this, arguments)
}

const ng = require('@angular/core')

function main () {
    const results = []

    // 1) 插件入口能加载、默认导出是 NgModule 类
    let mod
    try {
        mod = require(path.join(target, 'index.js'))
        const def = mod.default
        if (typeof def !== 'function') {
            throw new Error('默认导出不是类')
        }
        const ann = ng.ɵgetNgModuleDef ? null : null
        results.push(['入口模块加载', true, def.name])
    } catch (e) {
        results.push(['入口模块加载', false, e.message])
        print(results)
        process.exit(1)
    }

    // 2) 逐个解析 provider —— 这一步就是 Tabby 启动时做的事
    const providers = [
        { provide: ng.ApplicationRef, useValue: { injector: null } },
        { provide: ng.NgZone, useValue: { run: (f) => f() } },
        { provide: ng.ComponentFactoryResolver, useValue: {} },
        { provide: NotificationsService, useValue: new NotificationsService() },
        { provide: PlatformService, useValue: new PlatformService() },
        { provide: LogService, useValue: new LogService() },
        { provide: TerminalDecorator, useClass: require(path.join(target, 'sftp/decorator.js')).SftpExplorerDecorator, multi: true },
        { provide: TabContextMenuItemProvider, useClass: require(path.join(target, 'sftp/tab-menu.js')).SftpTabContextMenu, multi: true },
        { provide: require(path.join(target, 'sftp/overlay.service.js')).SftpOverlayService },
    ]

    let injector
    try {
        injector = ng.Injector.create({ providers })
        results.push(['创建 Injector', true, ''])
    } catch (e) {
        results.push(['创建 Injector', false, e.message])
        print(results)
        process.exit(1)
    }

    const checks = [
        ['SftpOverlayService', () => require(path.join(target, 'sftp/overlay.service.js')).SftpOverlayService],
        ['TerminalDecorator(multi)', () => TerminalDecorator],
        ['TabContextMenuItemProvider(multi)', () => TabContextMenuItemProvider],
    ]

    for (const [label, tokenFn] of checks) {
        try {
            const value = injector.get(tokenFn())
            const desc = Array.isArray(value) ? `数组(${value.length})` : (value && value.constructor ? value.constructor.name : String(value))
            results.push([label, true, desc])
        } catch (e) {
            results.push([label, false, e.message])
        }
    }

    // 3) 组件模板能否被 JIT 编译（读取 ɵcmp 会触发 compileComponent）
    try {
        const { SftpExplorerComponent } = require(path.join(target, 'sftp/explorer.component.js'))
        const cmp = SftpExplorerComponent.ɵcmp
        const sel = cmp?.selectors?.[0]?.[0]?.[0] ?? '?'
        results.push(['组件模板 JIT 编译', !!cmp, `selector=<${sel}>`])
    } catch (e) {
        results.push(['组件模板 JIT 编译', false, e.message])
    }

    // 4) NgModule 元数据能否编译（校验 declarations 归属）
    try {
        const modDef = mod.default.ɵmod
        results.push(['NgModule 编译', !!modDef, `${(modDef?.declarations ?? []).length} 个声明`])
    } catch (e) {
        results.push(['NgModule 编译', false, e.message])
    }

    print(results)
    process.exit(results.every(r => r[1]) ? 0 : 1)
}

function print (results) {
    const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n)
    for (const [name, ok, detail] of results) {
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${pad(name, 34)} ${detail}`)
    }
}

main()
