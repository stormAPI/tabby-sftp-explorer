export interface FsEntry {
    name: string
    fullPath: string
    isDirectory: boolean
    isSymlink: boolean
    size: number
    modified: Date|null
    mode: number
}

export function formatSize (size: number): string {
    if (size === null || size === undefined || isNaN(size)) {
        return ''
    }
    if (size < 1024) {
        return `${size} B`
    }
    const units = ['KB', 'MB', 'GB', 'TB']
    let value = size / 1024
    let i = 0
    while (value >= 1024 && i < units.length - 1) {
        value /= 1024
        i++
    }
    return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`
}

export function formatDate (d: Date|null): string {
    if (!d || isNaN(d.getTime())) {
        return ''
    }
    const p = (n: number, w = 2) => String(n).padStart(w, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function formatDuration (ms: number): string {
    if (!isFinite(ms) || ms < 0) {
        return '--'
    }
    const s = Math.round(ms / 1000)
    if (s < 60) {
        return `${s} 秒`
    }
    const m = Math.floor(s / 60)
    return `${m} 分 ${s % 60} 秒`
}

export function sortEntries (entries: FsEntry[]): FsEntry[] {
    return entries.slice().sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) {
            return a.isDirectory ? -1 : 1
        }
        return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
    })
}

export function basename (p: string): string {
    const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
    return parts[parts.length - 1] || p
}

export function extname (name: string): string {
    const m = /\.([^.\\/]+)$/.exec(name)
    return m ? m[1].toLowerCase() : ''
}
