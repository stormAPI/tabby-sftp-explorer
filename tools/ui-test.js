/* DOM 级冒烟测试：模拟 Tabby 的 SSH 标签页结构，验证工具栏按钮能被注入、点击、移除。
 * 用法: node tools/ui-test.js <dist目录>
 */
require('core-js/proposals/reflect-metadata')

const path = require('path')
const Module = require('module')
const { JSDOM } = require('jsdom')

const target = path.resolve(process.argv[2] || 'dist')

// ---- 模拟宿主模块 ----
class TerminalDecorator { attach () {} detach () {} }
class TabContextMenuItemProvider {}

const origLoad = Module._load
Module._load = function (request) {
    if (request === 'tabby-core') {
        return { NotificationsService: class {}, PlatformService: class {}, LogService: class {}, TabContextMenuItemProvider }
    }
    if (request === 'tabby-terminal') {
        return { TerminalDecorator, BaseTerminalTabComponent: class {} }
    }
    if (request === '@angular/core') {
        const deco = () => (cls) => cls
        return {
            Injectable: deco,
            Component: deco,
            NgModule: deco,
            Input: () => () => {},
            Output: () => () => {},
            ViewChild: () => () => {},
            HostListener: () => () => {},
            EventEmitter: class { },
        }
    }
    return origLoad.apply(this, arguments)
}

const dom = new JSDOM('<!doctype html><html><body></body></html>')
global.window = dom.window
global.document = dom.window.document
global.MutationObserver = dom.window.MutationObserver
global.HTMLElement = dom.window.HTMLElement
global.Element = dom.window.Element

const { SftpExplorerDecorator } = require(path.join(target, 'sftp/decorator.js'))

// 真实 Tabby 1.0.230 的结构：<terminal-toolbar>（宿主元素无 class）+ 内部 .content 投影区
function buildTab () {
    const root = document.createElement('div')
    root.className = 'terminal-tab'
    root.innerHTML = `
      <div class="terminal-toolbar-spacer"></div>
      <terminal-toolbar class="ng-star-inserted">
        <i class="fas fa-grip-vertical drag-handle"></i>
        <div class="content">
          <button class="btn btn-sm btn-link">SFTP</button>
        </div>
      </terminal-toolbar>
      <div class="terminal-content"></div>`
    document.body.appendChild(root)
    return root
}

const results = []
const record = (name, ok, detail = '') => results.push([name, ok, detail])

async function main () {
    const opened = []
    const overlay = {
        isSshTab: (t) => t?.profile?.type === 'ssh' || !!t?.sshSession,
        open: (t) => opened.push(t),
        close: () => {},
    }
    const dec = new SftpExplorerDecorator(overlay)

    const root = buildTab()
    const terminal = { profile: { type: 'ssh', options: { host: 'demo', user: 'root' } }, element: { nativeElement: root } }

    dec.attach(terminal)
    await new Promise(r => setTimeout(r, 400))

    const btn = root.querySelector('[data-tabby-sftp-explorer]')
    record('工具栏注入按钮', !!btn, btn ? `文本=${btn.textContent.trim()}` : '未找到')
    record('按钮位于 .content 内', !!btn && btn.parentElement.classList.contains('content'), btn ? `父节点=class"${btn.parentElement.className}"` : '')

    if (btn) {
        btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
        record('点击调用 overlay.open', opened.length === 1, `open 调用 ${opened.length} 次`)
    } else {
        record('点击调用 overlay.open', false, '按钮不存在')
    }

    // 重复 attach 不应产生第二个按钮
    dec.attach(terminal)
    await new Promise(r => setTimeout(r, 400))
    record('幂等（不重复注入）', root.querySelectorAll('[data-tabby-sftp-explorer]').length === 1,
        `按钮数=${root.querySelectorAll('[data-tabby-sftp-explorer]').length}`)

    dec.detach(terminal)
    record('detach 移除按钮', root.querySelectorAll('[data-tabby-sftp-explorer]').length === 0,
        `按钮数=${root.querySelectorAll('[data-tabby-sftp-explorer]').length}`)

    // 非 SSH 标签页不应注入
    const root2 = buildTab()
    const localTab = { profile: { type: 'local', options: {} }, element: { nativeElement: root2 } }
    dec.attach(localTab)
    await new Promise(r => setTimeout(r, 2400))
    record('本地标签页不注入', root2.querySelectorAll('[data-tabby-sftp-explorer]').length === 0,
        `按钮数=${root2.querySelectorAll('[data-tabby-sftp-explorer]').length}`)

    print()
}

function print () {
    const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n)
    for (const [name, ok, detail] of results) {
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${pad(name, 26)} ${detail}`)
    }
    const failed = results.filter(r => !r[1]).length
    console.log(`\n${results.length - failed}/${results.length} 通过`)
    process.exit(failed ? 1 : 0)
}

main()
