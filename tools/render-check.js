/**
 * 渲染对照实验：模拟「宿主注入了 svg 全局尺寸规则」时，组件的图标是否还能守住 14px。
 * 用法：node tools/render-check.js [--hostile]
 *   --hostile 额外注入 svg { width:100%; height:100% } 模拟 Tabby 的全局样式
 */
const fs = require('fs')
const path = require('path')

const hostile = process.argv.includes('--hostile')
const oldCss = process.argv.includes('--old')

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'sftp', 'explorer.component.ts'), 'utf8')
const start = src.indexOf('styles: [')
const tick = src.indexOf('`', start)
const end = src.lastIndexOf('`', src.indexOf(']', tick))
let css = src.slice(tick + 1, end)

if (oldCss) {
    // 还原成修复前的写法：只靠 SVG 的 width/height 属性，CSS 不兜底
    css = css
        .replace('.sfe-ico { flex: 0 0 14px; width: 14px; height: 14px; }', '.sfe-ico { flex: 0 0 auto; }')
        .replace(/\.sfe-icon-btn svg \{[^}]*\}/, '')
        .replace(/\.sfe-mid-btn svg \{[^}]*\}/, '')
        .replace(/\.sfe-logo svg \{[^}]*\}/, '')
}

const rows = []
for (let i = 0; i < 12; i++) {
    const isDir = i % 3 === 0
    rows.push(`<div class="sfe-row${i === 1 ? ' sfe-sel' : ''}">
      <span class="c-name">
        ${isDir
            ? '<svg class="sfe-ico dir" viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M1.6 3.6c0-.6.5-1.1 1.1-1.1h3.4l1.3 1.4h6.9c.6 0 1.1.5 1.1 1.1v7.4c0 .6-.5 1.1-1.1 1.1H2.7c-.6 0-1.1-.5-1.1-1.1V3.6z"></path></svg>'
            : '<svg class="sfe-ico file" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3.5 1.8h5.2l3.8 3.8v8.6H3.5z"></path><path d="M8.7 1.8v3.9h3.8"></path></svg>'}
        <span class="sfe-nm">example-file-name-${i}.tar.gz</span>
      </span>
      <span class="c-size">1.2 MB</span>
      <span class="c-date">2026-10-23 10:30</span>
    </div>`)
}

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body { margin:0; background:#151515; font-family: "Segoe UI", sans-serif; }
${hostile ? '/* 模拟宿主注入的全局规则 */\nsvg { width: 100%; height: 100%; }\n' : ''}
${css}
.sfe-col { width: 520px; display: flex; flex-direction: column; background: #1f1f1f; margin: 20px; }
</style></head>
<body>
  <section class="sfe-col">
    <div class="sfe-list">
      <div class="sfe-row sfe-head-row">
        <span class="c-name">名称 ↑</span>
        <span class="c-size">大小</span>
        <span class="c-date">修改时间</span>
      </div>
      ${rows.join('\n')}
    </div>
  </section>
</body></html>`

const out = path.join(process.env.TEMP, `sfe-${hostile ? 'hostile' : 'baseline'}${oldCss ? '-old' : ''}.html`)
fs.writeFileSync(out, html, 'utf8')
console.log(out)
