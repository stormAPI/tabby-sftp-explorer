import * as fs from 'fs'
import * as path from 'path'

/**
 * 启动标记。
 * Tabby 渲染进程的 console 输出**不会**写进 %APPDATA%\tabby\log.txt，
 * 所以没法从日志判断插件到底有没有被加载。这里把一行记录追加到独立文件，
 * 排查「插件没被扫描到」和「插件加载了但按钮没注入」时一眼就能区分。
 *
 * 文件：%APPDATA%\tabby\sftp-explorer-load.log
 */
export function writeLoadMarker (): void {
    try {
        const roaming = process.env.APPDATA
            ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming')
        const file = path.join(roaming, 'tabby', 'sftp-explorer-load.log')
        const line = `${new Date().toISOString()} loaded pid=${process.pid}\n`
        fs.appendFileSync(file, line)
    } catch {
        // 纯诊断用途，失败不影响插件本体
    }
}
