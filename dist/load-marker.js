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
exports.writeLoadMarker = writeLoadMarker;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/**
 * 启动标记。
 * Tabby 渲染进程的 console 输出**不会**写进 %APPDATA%\tabby\log.txt，
 * 所以没法从日志判断插件到底有没有被加载。这里把一行记录追加到独立文件，
 * 排查「插件没被扫描到」和「插件加载了但按钮没注入」时一眼就能区分。
 *
 * 文件：%APPDATA%\tabby\sftp-explorer-load.log
 */
function writeLoadMarker() {
    try {
        const roaming = process.env.APPDATA
            ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming');
        const file = path.join(roaming, 'tabby', 'sftp-explorer-load.log');
        const line = `${new Date().toISOString()} loaded pid=${process.pid}\n`;
        fs.appendFileSync(file, line);
    }
    catch {
        // 纯诊断用途，失败不影响插件本体
    }
}
