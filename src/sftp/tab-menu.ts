import { Injectable } from '@angular/core'
import { TabContextMenuItemProvider, MenuItemOptions } from 'tabby-core'
import { SftpOverlayService } from './overlay.service'

/**
 * 在标签页右键菜单中提供入口（工具栏不可见时的兜底）。
 */
@Injectable()
export class SftpTabContextMenu extends TabContextMenuItemProvider {
    weight = 5

    constructor (private overlay: SftpOverlayService) {
        super()
    }

    async getItems (tab: any): Promise<MenuItemOptions[]> {
        if (!this.overlay.isSshTab(tab) || !this.overlay.isConnected(tab)) {
            return []
        }
        return [
            {
                label: 'SFTP 文件管理',
                click: () => this.overlay.open(tab),
            },
        ]
    }
}
