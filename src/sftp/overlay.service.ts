import { ApplicationRef, ComponentFactoryResolver, Injectable, Injector, NgZone, createComponent } from '@angular/core'
import { NotificationsService, LogService } from 'tabby-core'
import { SftpExplorerComponent } from './explorer.component'

interface Overlay {
    ref: any
    host: HTMLElement
}

/**
 * 负责按终端实例创建/销毁 SFTP 浮层，工具栏按钮和右键菜单共用。
 */
@Injectable()
export class SftpOverlayService {
    private overlays = new WeakMap<any, Overlay>()
    private log: any

    constructor (
        private injector: Injector,
        private appRef: ApplicationRef,
        private zone: NgZone,
        private resolver: ComponentFactoryResolver,
        private notifications: NotificationsService,
        logService: LogService,
    ) {
        this.log = logService.create('sftp-explorer')
    }

    isSshTab (terminal: any): boolean {
        if (!terminal) {
            return false
        }
        const profile = this.profileOf(terminal)
        return profile?.type === 'ssh' || !!terminal.sshSession || !!profile?.options?.host
    }

    /** Tabby 不同版本对 profile 的挂载位置不同：profile / _profile / tab.profile */
    profileOf (terminal: any): any {
        return terminal?.profile ?? terminal?._profile ?? terminal?.tab?.profile ?? null
    }

    isConnected (terminal: any): boolean {
        const session = terminal?.sshSession
        return !!session && session.open !== false
    }

    open (terminal: any): void {
        if (!this.isSshTab(terminal)) {
            this.notifications.error('SFTP 资源管理器', '当前标签页不是 SSH 会话')
            return
        }
        if (!this.isConnected(terminal)) {
            this.notifications.error('SFTP 资源管理器', 'SSH 尚未连接，请先连接终端')
            return
        }

        const existing = this.overlays.get(terminal)
        if (existing) {
            existing.host.style.display = ''
            return
        }

        try {
            this.zone.run(() => {
                const ref = this.createExplorer()
                ref.instance.terminal = terminal
                ref.instance.sshSession = terminal.sshSession
                ref.instance.hostLabel = this.connectionLabel(terminal)
                ref.instance.closed.subscribe(() => this.close(terminal))

                this.appRef.attachView(ref.hostView)
                const host = ref.location.nativeElement as HTMLElement
                document.body.appendChild(host)
                ref.changeDetectorRef.detectChanges()

                this.overlays.set(terminal, { ref, host })
                this.log.info('SFTP 面板已打开', this.connectionLabel(terminal))
            })
        } catch (error) {
            this.log.error('打开 SFTP 面板失败', error)
            this.notifications.error('无法打开 SFTP 面板', error?.message ?? String(error))
        }
    }

    /**
     * Angular 14+ 优先用 createComponent；万一宿主版本没有该 API，
     * 退回旧的 ComponentFactoryResolver（Tabby 1.0.230 = Angular 15.2.10，两者都有）。
     */
    private createExplorer (): any {
        if (typeof createComponent === 'function') {
            const envInjector = (this.appRef as any).injector ?? this.injector
            try {
                return createComponent(SftpExplorerComponent, { environmentInjector: envInjector })
            } catch (error) {
                this.log.warn('createComponent 失败，回退到 ComponentFactoryResolver', error)
            }
        }
        if (!this.resolver) {
            throw new Error('当前 Tabby 版本不支持动态创建组件')
        }
        const factory = this.resolver.resolveComponentFactory(SftpExplorerComponent)
        return factory.create(this.injector)
    }

    close (terminal: any): void {
        const overlay = this.overlays.get(terminal)
        if (!overlay) {
            return
        }
        try {
            this.appRef.detachView(overlay.ref.hostView)
            overlay.ref.destroy()
            overlay.host.remove()
        } catch (error) {
            this.log.error('关闭 SFTP 面板失败', error)
        }
        this.overlays.delete(terminal)
    }

    closeForElement (element: HTMLElement): void {
        // 供 decorator 在 Tab 销毁时调用
    }

    private connectionLabel (terminal: any): string {
        const options = this.profileOf(terminal)?.options ?? {}
        const user = options.user
        const host = options.host
        if (user && host) {
            return `${user}@${host}`
        }
        return host || terminal?.profile?.name || 'SSH'
    }
}
