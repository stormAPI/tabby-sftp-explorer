"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemoteFs = void 0;
const fs = __importStar(require("fs"));
// SSH_FXF_* 打开标志，与 SFTP 协议一致（SFTPSession.open 会透传给 russh）
const OPEN_READ = 0x00000001;
const OPEN_WRITE = 0x00000002;
const OPEN_CREATE = 0x00000008;
const OPEN_TRUNC = 0x00000010;
/**
 * 对 Tabby 内置 SSH 会话的 SFTP 能力做一层薄封装。
 * 使用鸭子类型，不 import 'tabby-ssh'，避免重复加载宿主内置插件。
 */
class RemoteFs {
    constructor(sshSession) {
        this.sshSession = sshSession;
        this.sftp = null;
    }
    get connected() {
        return !!this.sshSession && this.sshSession.open !== false;
    }
    async connect() {
        if (this.sftp) {
            return;
        }
        if (!this.sshSession || typeof this.sshSession.openSFTP !== 'function') {
            throw new Error('当前标签页不是可用的 SSH 会话');
        }
        this.sftp = await this.sshSession.openSFTP();
    }
    async readdir(dir) {
        await this.connect();
        const raw = await this.sftp.readdir(dir);
        const list = raw.map((e) => ({
            name: e.name,
            fullPath: e.fullPath,
            isDirectory: !!e.isDirectory,
            isSymlink: !!e.isSymlink,
            size: e.size || 0,
            modified: e.modified || null,
            mode: e.mode || 0,
        }));
        await this.resolveLinks(list);
        return list;
    }
    /**
     * readdir 返回的元数据里，符号链接只标出「自己是链接」，不带目标类型，
     * 于是指向目录的链接（服务器上很常见的「映射目录」）会被当成文件：
     * 图标变成文件、双击变成下载。这里补一次解析，把指向目录的链接纠正成目录。
     *
     * 兼容两种服务器实现：stat 跟随链接（直接给出目录）、stat 不跟随（仍返回 Symlink），
     * 后者再用 readdir 探测，能列出内容就算目录。断链保持文件，不抛错。
     */
    async resolveLinks(list) {
        const links = list.filter(e => e.isSymlink && !e.isDirectory);
        if (!links.length) {
            return;
        }
        const limit = 6;
        let cursor = 0;
        const worker = async () => {
            while (cursor < links.length) {
                const entry = links[cursor++];
                try {
                    const st = await this.stat(entry.fullPath);
                    if (st.isDirectory) {
                        entry.isDirectory = true;
                        entry.size = 0;
                        continue;
                    }
                    if (!st.isSymlink) {
                        // stat 明确了这是普通文件
                        entry.size = st.size;
                        continue;
                    }
                }
                catch {
                    // stat 失败（断链 / 无权限），下面用 readdir 再确认一次
                }
                try {
                    await this.sftp.readdir(entry.fullPath);
                    entry.isDirectory = true;
                    entry.size = 0;
                }
                catch {
                    // 断链或确实不是目录，保持文件
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(limit, links.length) }, worker));
    }
    async stat(p) {
        await this.connect();
        const e = await this.sftp.stat(p);
        return {
            name: e.name,
            fullPath: e.fullPath,
            isDirectory: !!e.isDirectory,
            isSymlink: !!e.isSymlink,
            size: e.size || 0,
            modified: e.modified || null,
            mode: e.mode || 0,
        };
    }
    async mkdir(p) {
        await this.connect();
        await this.sftp.mkdir(p);
    }
    async rename(from, to) {
        await this.connect();
        await this.sftp.rename(from, to);
    }
    async remove(entry) {
        await this.connect();
        // 链接本身不能当目录递归删除，否则会删掉它指向的真实内容
        if (entry.isDirectory && !entry.isSymlink) {
            await this.removeRecursive(entry.fullPath);
        }
        else {
            await this.sftp.unlink(entry.fullPath);
        }
    }
    async removeRecursive(p) {
        const children = await this.readdir(p).catch(() => []);
        for (const child of children) {
            if (child.name === '.' || child.name === '..') {
                continue;
            }
            if (child.isDirectory && !child.isSymlink) {
                await this.removeRecursive(child.fullPath);
            }
            else {
                await this.sftp.unlink(child.fullPath);
            }
        }
        await this.sftp.rmdir(p);
    }
    async exists(p) {
        try {
            await this.stat(p);
            return true;
        }
        catch {
            return false;
        }
    }
    /** 判断某个路径最终是不是目录（跟随链接），用于双击/打开时的兜底 */
    async isDirectoryPath(p) {
        try {
            const st = await this.stat(p);
            if (st.isDirectory) {
                return true;
            }
            if (!st.isSymlink) {
                return false;
            }
        }
        catch {
            // 继续用 readdir 探测
        }
        try {
            await this.connect();
            await this.sftp.readdir(p);
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * 解析远端登录用户的 home 目录。
     * SFTP 协议不展开 `~`，Tabby 的 SFTPSession 也没暴露 realpath，所以分两级：
     *   1. 读 /etc/passwd 精确拿（Linux 的 /home/xxx、/root，macOS 的 /Users/xxx、/var/root 都在里面）
     *   2. 拿不到就按各平台的常见位置逐个 readdir 探测
     */
    async resolveHome(user) {
        const candidates = [];
        const push = (p) => {
            if (p && p.trim() && candidates.indexOf(p) < 0) {
                candidates.push(p);
            }
        };
        push(await this.homeFromPasswd(user));
        if (user) {
            push(`/home/${user}`);
            push(`/Users/${user}`);
        }
        push('/root');
        push('/var/root');
        push('/Users');
        push('/home');
        push('~');
        for (const candidate of candidates) {
            try {
                await this.readdir(candidate);
                return candidate;
            }
            catch {
                // 换下一个候选
            }
        }
        return '/';
    }
    /** 从 /etc/passwd 里查该用户的 home 字段（第 6 列） */
    async homeFromPasswd(user) {
        if (!user) {
            return undefined;
        }
        try {
            const text = await this.readTextFile('/etc/passwd');
            for (const line of text.split('\n')) {
                const parts = line.split(':');
                if (parts.length >= 6 && parts[0] === user) {
                    const home = parts[5].trim();
                    if (home && home !== '/') {
                        return home;
                    }
                }
            }
        }
        catch {
            // 无权限或文件不存在（部分服务器），退回探测
        }
        return undefined;
    }
    async readTextFile(p, limit = 256 * 1024) {
        await this.connect();
        const handle = await this.sftp.open(p, OPEN_READ);
        const chunks = [];
        let total = 0;
        try {
            while (total < limit) {
                const chunk = await handle.read();
                if (!chunk || !chunk.length) {
                    break;
                }
                chunks.push(Buffer.from(chunk));
                total += chunk.length;
            }
        }
        finally {
            await handle.close().catch(() => null);
        }
        return Buffer.concat(chunks).toString('utf8');
    }
    async uploadFile(localPath, remotePath, onProgress, isCancelled) {
        await this.connect();
        const total = (await fs.promises.stat(localPath)).size;
        let transferred = 0;
        const handle = await this.sftp.open(remotePath, OPEN_WRITE | OPEN_CREATE | OPEN_TRUNC);
        const stream = fs.createReadStream(localPath, { highWaterMark: 256 * 1024 });
        try {
            for await (const chunk of stream) {
                if (isCancelled()) {
                    throw new Error('已取消');
                }
                await handle.write(chunk);
                transferred += chunk.length;
                onProgress(transferred, total);
            }
        }
        catch (error) {
            // 失败时尽量清掉半截文件
            await this.sftp.unlink(remotePath).catch(() => null);
            throw error;
        }
        finally {
            stream.destroy();
            await handle.close().catch(() => null);
        }
    }
    async downloadFile(remotePath, localPath, onProgress, isCancelled) {
        await this.connect();
        const stat = await this.stat(remotePath);
        const total = stat.size;
        let transferred = 0;
        const handle = await this.sftp.open(remotePath, OPEN_READ);
        const stream = fs.createWriteStream(localPath);
        try {
            while (true) {
                if (isCancelled()) {
                    throw new Error('已取消');
                }
                const chunk = await handle.read();
                if (!chunk || !chunk.length) {
                    break;
                }
                await new Promise((resolve, reject) => {
                    stream.write(chunk, err => (err ? reject(err) : resolve()));
                });
                transferred += chunk.length;
                onProgress(transferred, total);
            }
        }
        catch (error) {
            stream.destroy();
            await fs.promises.unlink(localPath).catch(() => null);
            throw error;
        }
        finally {
            await handle.close().catch(() => null);
        }
        await new Promise(resolve => stream.end(resolve));
    }
    /**
     * 远程 → 远程：以主机为中转直接搬运，不落本地临时文件。
     * 两边各开一个句柄，读一块写一块，进度按源文件大小算。
     */
    async copyFileTo(dst, srcPath, dstPath, onProgress, isCancelled) {
        await this.connect();
        await dst.connect();
        const stat = await this.stat(srcPath);
        const total = stat.size;
        let transferred = 0;
        const srcHandle = await this.sftp.open(srcPath, OPEN_READ);
        const dstHandle = await dst.sftp.open(dstPath, OPEN_WRITE | OPEN_CREATE | OPEN_TRUNC);
        try {
            while (true) {
                if (isCancelled()) {
                    throw new Error('已取消');
                }
                const chunk = await srcHandle.read();
                if (!chunk || !chunk.length) {
                    break;
                }
                await dstHandle.write(chunk);
                transferred += chunk.length;
                onProgress(transferred, total);
            }
        }
        catch (error) {
            // 失败时清掉目标端的半截文件
            await dst.sftp.unlink(dstPath).catch(() => null);
            throw error;
        }
        finally {
            await srcHandle.close().catch(() => null);
            await dstHandle.close().catch(() => null);
        }
    }
}
exports.RemoteFs = RemoteFs;
