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
const core_1 = require("@angular/core");
const common_1 = require("@angular/common");
const tabby_core_1 = require("tabby-core");
const tabby_terminal_1 = require("tabby-terminal");
const explorer_component_1 = require("./sftp/explorer.component");
const overlay_service_1 = require("./sftp/overlay.service");
const decorator_1 = require("./sftp/decorator");
const tab_menu_1 = require("./sftp/tab-menu");
const load_marker_1 = require("./load-marker");
let SftpExplorerModule = class SftpExplorerModule {
    constructor() {
        (0, load_marker_1.writeLoadMarker)();
    }
};
SftpExplorerModule = __decorate([
    (0, core_1.NgModule)({
        imports: [
            common_1.CommonModule,
        ],
        declarations: [
            explorer_component_1.SftpExplorerComponent,
        ],
        providers: [
            overlay_service_1.SftpOverlayService,
            { provide: tabby_terminal_1.TerminalDecorator, useClass: decorator_1.SftpExplorerDecorator, multi: true },
            { provide: tabby_core_1.TabContextMenuItemProvider, useClass: tab_menu_1.SftpTabContextMenu, multi: true },
        ],
    }),
    __metadata("design:paramtypes", [])
], SftpExplorerModule);
exports.default = SftpExplorerModule;
