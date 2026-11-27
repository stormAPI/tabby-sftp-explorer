import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { TabContextMenuItemProvider } from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'
import { SftpExplorerComponent } from './sftp/explorer.component'
import { SftpOverlayService } from './sftp/overlay.service'
import { SftpExplorerDecorator } from './sftp/decorator'
import { SftpTabContextMenu } from './sftp/tab-menu'
import { writeLoadMarker } from './load-marker'

@NgModule({
    imports: [
        CommonModule,
    ],
    declarations: [
        SftpExplorerComponent,
    ],
    providers: [
        SftpOverlayService,
        { provide: TerminalDecorator, useClass: SftpExplorerDecorator, multi: true },
        { provide: TabContextMenuItemProvider, useClass: SftpTabContextMenu, multi: true },
    ],
})
export default class SftpExplorerModule {
    constructor () {
        writeLoadMarker()
    }
}
