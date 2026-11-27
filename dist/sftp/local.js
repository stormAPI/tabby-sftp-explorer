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
exports.defaultLocalPath = defaultLocalPath;
exports.listLocal = listLocal;
exports.mkdirLocal = mkdirLocal;
exports.renameLocal = renameLocal;
exports.removeLocal = removeLocal;
exports.existsLocal = existsLocal;
exports.isDirectoryLocal = isDirectoryLocal;
exports.listDrives = listDrives;
exports.parentLocalPath = parentLocalPath;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
function defaultLocalPath() {
    try {
        return os.homedir();
    }
    catch {
        return 'C:\\';
    }
}
async function listLocal(dir) {
    const items = await fs.promises.readdir(dir, { withFileTypes: true });
    const result = [];
    for (const item of items) {
        const fullPath = path.join(dir, item.name);
        let isDirectory = item.isDirectory();
        let isSymlink = item.isSymbolicLink();
        let size = 0;
        let modified = null;
        try {
            const st = isSymlink ? await fs.promises.stat(fullPath) : await fs.promises.lstat(fullPath);
            isDirectory = st.isDirectory();
            size = st.size;
            modified = st.mtime;
        }
        catch {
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
        });
    }
    return result;
}
async function mkdirLocal(p) {
    await fs.promises.mkdir(p, { recursive: false });
}
async function renameLocal(from, to) {
    await fs.promises.rename(from, to);
}
async function removeLocal(target) {
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2 });
}
async function existsLocal(p) {
    try {
        await fs.promises.lstat(p);
        return true;
    }
    catch {
        return false;
    }
}
/** 跟随链接/联接判断最终是不是目录（Windows 的 junction、网络映射目录同样适用） */
async function isDirectoryLocal(p) {
    try {
        const st = await fs.promises.stat(p);
        return st.isDirectory();
    }
    catch {
        return false;
    }
}
function listDrives() {
    const drives = [];
    if (process.platform !== 'win32') {
        return ['/'];
    }
    for (let i = 65; i <= 90; i++) {
        const letter = String.fromCharCode(i) + ':';
        try {
            if (fs.existsSync(letter + '\\')) {
                drives.push(letter + '\\');
            }
        }
        catch {
            // ignore
        }
    }
    return drives;
}
function parentLocalPath(p) {
    const parent = path.dirname(p);
    return parent === p ? p : parent;
}
