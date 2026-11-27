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
exports.writeDiag = writeDiag;
exports.findSizeRules = findSizeRules;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/**
 * 渲染诊断。
 * 渲染进程的 console 不会落到 log.txt，遇到「元素尺寸不对」这类只能看
 * computed style 的问题时，把关键信息追加到独立文件里。
 *
 * 文件：%APPDATA%\tabby\sftp-explorer-diag.log
 */
function logFile() {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming');
    return path.join(roaming, 'tabby', 'sftp-explorer-diag.log');
}
function writeDiag(tag, payload) {
    try {
        fs.appendFileSync(logFile(), `${new Date().toISOString()} [${tag}] ${JSON.stringify(payload)}\n`);
    }
    catch {
        // 纯诊断，失败不影响插件
    }
}
/** 列出所有「会给该元素设置 width/height」且当前匹配的样式规则 */
function findSizeRules(element) {
    const hits = [];
    const sheets = Array.from(document.styleSheets ?? []);
    for (const sheet of sheets) {
        let rules;
        try {
            rules = sheet.cssRules;
        }
        catch {
            continue; // 跨域样式表读不到
        }
        for (const rule of Array.from(rules ?? [])) {
            const styleRule = rule;
            if (!styleRule.selectorText || !styleRule.style) {
                continue;
            }
            const width = styleRule.style.getPropertyValue('width');
            const height = styleRule.style.getPropertyValue('height');
            if (!width && !height) {
                continue;
            }
            let matched = false;
            try {
                matched = element.matches(styleRule.selectorText);
            }
            catch {
                matched = false;
            }
            if (matched) {
                hits.push(`${styleRule.selectorText} { width:${width || '-'}; height:${height || '-'} }`);
            }
            if (hits.length >= 24) {
                return hits;
            }
        }
    }
    return hits;
}
