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
exports.SftpOverlayService = void 0;
const core_1 = require("@angular/core");
const tabby_core_1 = require("tabby-core");
const explorer_component_1 = require("./explorer.component");
/**
 * 负责按终端实例创建/销毁 SFTP 浮层，工具栏按钮和右键菜单共用。
 */
let SftpOverlayService = class SftpOverlayService {
    constructor(injector, appRef, zone, resolver, notifications, logService) {
        this.injector = injector;
        this.appRef = appRef;
        this.zone = zone;
        this.resolver = resolver;
        this.notifications = notifications;
        this.overlays = new WeakMap();
        this.log = logService.create('sftp-explorer');
    }
    isSshTab(terminal) {
        if (!terminal) {
            return false;
        }
        const profile = this.profileOf(terminal);
        return profile?.type === 'ssh' || !!terminal.sshSession || !!profile?.options?.host;
    }
    /** Tabby 不同版本对 profile 的挂载位置不同：profile / _profile / tab.profile */
    profileOf(terminal) {
        return terminal?.profile ?? terminal?._profile ?? terminal?.tab?.profile ?? null;
    }
    isConnected(terminal) {
        const session = terminal?.sshSession;
        return !!session && session.open !== false;
    }
    open(terminal) {
        if (!this.isSshTab(terminal)) {
            this.notifications.error('SFTP 资源管理器', '当前标签页不是 SSH 会话');
            return;
        }
        if (!this.isConnected(terminal)) {
            this.notifications.error('SFTP 资源管理器', 'SSH 尚未连接，请先连接终端');
            return;
        }
        const existing = this.overlays.get(terminal);
        if (existing) {
            existing.host.style.display = '';
            return;
        }
        try {
            this.zone.run(() => {
                const ref = this.createExplorer();
                ref.instance.terminal = terminal;
                ref.instance.sshSession = terminal.sshSession;
                ref.instance.hostLabel = this.connectionLabel(terminal);
                ref.instance.closed.subscribe(() => this.close(terminal));
                this.appRef.attachView(ref.hostView);
                const host = ref.location.nativeElement;
                document.body.appendChild(host);
                ref.changeDetectorRef.detectChanges();
                this.overlays.set(terminal, { ref, host });
                this.log.info('SFTP 面板已打开', this.connectionLabel(terminal));
            });
        }
        catch (error) {
            this.log.error('打开 SFTP 面板失败', error);
            this.notifications.error('无法打开 SFTP 面板', error?.message ?? String(error));
        }
    }
    /**
     * Angular 14+ 优先用 createComponent；万一宿主版本没有该 API，
     * 退回旧的 ComponentFactoryResolver（Tabby 1.0.230 = Angular 15.2.10，两者都有）。
     */
    createExplorer() {
        if (typeof core_1.createComponent === 'function') {
            const envInjector = this.appRef.injector ?? this.injector;
            try {
                return (0, core_1.createComponent)(explorer_component_1.SftpExplorerComponent, { environmentInjector: envInjector });
            }
            catch (error) {
                this.log.warn('createComponent 失败，回退到 ComponentFactoryResolver', error);
            }
        }
        if (!this.resolver) {
            throw new Error('当前 Tabby 版本不支持动态创建组件');
        }
        const factory = this.resolver.resolveComponentFactory(explorer_component_1.SftpExplorerComponent);
        return factory.create(this.injector);
    }
    close(terminal) {
        const overlay = this.overlays.get(terminal);
        if (!overlay) {
            return;
        }
        try {
            this.appRef.detachView(overlay.ref.hostView);
            overlay.ref.destroy();
            overlay.host.remove();
        }
        catch (error) {
            this.log.error('关闭 SFTP 面板失败', error);
        }
        this.overlays.delete(terminal);
    }
    closeForElement(element) {
        // 供 decorator 在 Tab 销毁时调用
    }
    connectionLabel(terminal) {
        const options = this.profileOf(terminal)?.options ?? {};
        const user = options.user;
        const host = options.host;
        if (user && host) {
            return `${user}@${host}`;
        }
        return host || terminal?.profile?.name || 'SSH';
    }
};
exports.SftpOverlayService = SftpOverlayService;
exports.SftpOverlayService = SftpOverlayService = __decorate([
    (0, core_1.Injectable)(),
    __metadata("design:paramtypes", [core_1.Injector,
        core_1.ApplicationRef,
        core_1.NgZone,
        core_1.ComponentFactoryResolver,
        tabby_core_1.NotificationsService,
        tabby_core_1.LogService])
], SftpOverlayService);
