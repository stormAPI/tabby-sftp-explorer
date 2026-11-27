import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { FsEntry } from '../util'

export function defaultLocalPath (): string {
    try {
        return os.homedir()
    } catch {
        return 'C:\\'
    }
}

export async function listLocal (dir: string): Promise<FsEntry[]> {
    const items = await fs.promises.readdir(dir, { withFileTypes: true })
    const result: FsEntry[] = []
    for (const item of items) {
        const fullPath = path.join(dir, item.name)
        let isDirectory = item.isDirectory()
        let isSymlink = item.isSymbolicLink()
        let size = 0
        let modified: Date|null = null
        try {
            const st = isSymlink ? await fs.promises.stat(fullPath) : await fs.promises.lstat(fullPath)
            isDirectory = st.isDirectory()
            size = st.size
            modified = st.mtime
        } catch {
            // 无权限或断链，保留基本信息
        }
        result.push({
            name: item.name,
            fullPath,
            isDirectory,
            isSymlink,
            size: isDirectory ? 0 : size,
            modified,
            mode: 0,
        })
    }
    return result
}

export async function mkdirLocal (p: string): Promise<void> {
    await fs.promises.mkdir(p, { recursive: false })
}

export async function renameLocal (from: string, to: string): Promise<void> {
    await fs.promises.rename(from, to)
}

export async function removeLocal (target: string): Promise<void> {
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2 })
}

export async function existsLocal (p: string): Promise<boolean> {
    try {
        await fs.promises.lstat(p)
        return true
    } catch {
        return false
    }
}

/** 跟随链接/联接判断最终是不是目录（Windows 的 junction、网络映射目录同样适用） */
export async function isDirectoryLocal (p: string): Promise<boolean> {
    try {
        const st = await fs.promises.stat(p)
        return st.isDirectory()
    } catch {
        return false
    }
}

export function listDrives (): string[] {
    const drives: string[] = []
    if (process.platform !== 'win32') {
        return ['/']
    }
    for (let i = 65; i <= 90; i++) {
        const letter = String.fromCharCode(i) + ':'
        try {
            if (fs.existsSync(letter + '\\')) {
                drives.push(letter + '\\')
            }
        } catch {
            // ignore
        }
    }
    return drives
}

export function parentLocalPath (p: string): string {
    const parent = path.dirname(p)
    return parent === p ? p : parent
}
