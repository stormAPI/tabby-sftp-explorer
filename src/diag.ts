import * as fs from 'fs'
import * as path from 'path'

/**
 * 渲染诊断。
 * 渲染进程的 console 不会落到 log.txt，遇到「元素尺寸不对」这类只能看
 * computed style 的问题时，把关键信息追加到独立文件里。
 *
 * 文件：%APPDATA%\tabby\sftp-explorer-diag.log
 */

function logFile (): string {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming')
    return path.join(roaming, 'tabby', 'sftp-explorer-diag.log')
}

export function writeDiag (tag: string, payload: any): void {
    try {
        fs.appendFileSync(logFile(), `${new Date().toISOString()} [${tag}] ${JSON.stringify(payload)}\n`)
    } catch {
        // 纯诊断，失败不影响插件
    }
}

/** 列出所有「会给该元素设置 width/height」且当前匹配的样式规则 */
export function findSizeRules (element: Element): string[] {
    const hits: string[] = []
    const sheets = Array.from(document.styleSheets ?? [])
    for (const sheet of sheets) {
        let rules: CSSRuleList
        try {
            rules = (sheet as CSSStyleSheet).cssRules
        } catch {
            continue // 跨域样式表读不到
        }
        for (const rule of Array.from(rules ?? [])) {
            const styleRule = rule as CSSStyleRule
            if (!styleRule.selectorText || !styleRule.style) {
                continue
            }
            const width = styleRule.style.getPropertyValue('width')
            const height = styleRule.style.getPropertyValue('height')
            if (!width && !height) {
                continue
            }
            let matched = false
            try {
                matched = element.matches(styleRule.selectorText)
            } catch {
                matched = false
            }
            if (matched) {
                hits.push(`${styleRule.selectorText} { width:${width || '-'}; height:${height || '-'} }`)
            }
            if (hits.length >= 24) {
                return hits
            }
        }
    }
    return hits
}
