"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SftpExplorerDecorator = void 0;
const core_1 = require("@angular/core");
const tabby_terminal_1 = require("tabby-terminal");
const overlay_service_1 = require("./overlay.service");
const BTN_ATTR = 'data-tabby-sftp-explorer';
/**
 * 工具栏宿主元素的选择器，按优先级排列。
 * Tabby 1.0.230 里工具栏是 `<terminal-toolbar>` 组件（宿主元素没有 class），
 * 所有按钮作为投影内容放进它内部的 `.content` 里。
 */
const TOOLBAR_SELECTORS = [
    'terminal-toolbar .content',
    'terminal-toolbar',
    '.terminal-toolbar .content',
    '.terminal-toolbar',
    '.btn-toolbar',
];
const ICON = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" style="vertical-align:-2px;margin-right:4px">
<rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.4"></rect>
<path d="M1.6 6.1h12.8"></path>
<path d="M6.1 6.1v7.3"></path>
</svg>`;
/**
 * 在 SSH 终端工具栏注入 "SFTP" 按钮。
 * Tabby 没有 per-session 的工具栏 API，因此这里在工具栏 DOM 渲染后按需插入。
 */
let SftpExplorerDecorator = class SftpExplorerDecorator extends tabby_terminal_1.TerminalDecorator {
    constructor(overlay) {
        super();
        this.overlay = overlay;
        this.timers = new WeakMap();
        this.observers = new WeakMap();
        this.buttons = new WeakMap();
    }
    attach(terminal) {
        super.attach(terminal);
        // 工具栏可能在 tab 建立后一段时间才渲染，用轮询 + MutationObserver 兜住
        let tries = 0;
        const stop = () => {
            const timer = this.timers.get(terminal);
            if (timer) {
                clearInterval(timer);
                this.timers.delete(terminal);
            }
            const ob = this.observers.get(terminal);
            if (ob) {
                ob.disconnect();
                this.observers.delete(terminal);
            }
        };
        const timer = setInterval(() => {
            tries++;
            // profile 可能晚于 attach 赋值，给 2 秒的宽限再判定为非 SSH
            if (!this.overlay.isSshTab(terminal)) {
                if (tries >= 8) {
                    stop();
                }
                return;
            }
            if (this.installButton(terminal) || tries > 40) {
                stop();
            }
        }, 250);
        this.timers.set(terminal, timer);
        const root = terminal?.element?.nativeElement ?? null;
        if (root && typeof MutationObserver !== 'undefined') {
            const observer = new MutationObserver(() => {
                if (this.overlay.isSshTab(terminal) && this.installButton(terminal)) {
                    this.observers.delete(terminal);
                    observer.disconnect();
                }
            });
            observer.observe(root, { childList: true, subtree: true });
            this.observers.set(terminal, observer);
        }
    }
    detach(terminal) {
        const timer = this.timers.get(terminal);
        if (timer) {
            clearInterval(timer);
            this.timers.delete(terminal);
        }
        const observer = this.observers.get(terminal);
        if (observer) {
            observer.disconnect();
            this.observers.delete(terminal);
        }
        const button = this.buttons.get(terminal);
        if (button?.parentElement) {
            button.parentElement.removeChild(button);
        }
        this.buttons.delete(terminal);
        this.overlay.close(terminal);
        super.detach(terminal);
    }
    installButton(terminal) {
        const root = terminal?.element?.nativeElement ?? null;
        if (!root) {
            return false;
        }
        const toolbar = this.findToolbar(root);
        if (!toolbar) {
            return false;
        }
        if (root.querySelector(`[${BTN_ATTR}]`)) {
            return true;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm btn-link';
        button.setAttribute(BTN_ATTR, '1');
        button.title = 'SFTP 资源管理器（本地 ↔ 远程）';
        button.innerHTML = `${ICON}<span>SFTP</span>`;
        button.style.pointerEvents = 'auto';
        button.style.flexShrink = '0';
        button.addEventListener('mousedown', event => event.stopPropagation());
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            this.overlay.open(terminal);
        });
        // 放在工具栏最前面，靠近原生 SFTP 按钮
        toolbar.insertBefore(button, toolbar.firstChild);
        this.buttons.set(terminal, button);
        return true;
    }
    findToolbar(root) {
        for (const selector of TOOLBAR_SELECTORS) {
            const el = root.querySelector(selector);
            if (el) {
                return el;
            }
        }
        return null;
    }
};
exports.SftpExplorerDecorator = SftpExplorerDecorator;
exports.SftpExplorerDecorator = SftpExplorerDecorator = __decorate([
    (0, core_1.Injectable)(),
    __metadata("design:paramtypes", [overlay_service_1.SftpOverlayService])
], SftpExplorerDecorator);
