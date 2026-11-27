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
exports.SftpTabContextMenu = void 0;
const core_1 = require("@angular/core");
const tabby_core_1 = require("tabby-core");
const overlay_service_1 = require("./overlay.service");
/**
 * 在标签页右键菜单中提供入口（工具栏不可见时的兜底）。
 */
let SftpTabContextMenu = class SftpTabContextMenu extends tabby_core_1.TabContextMenuItemProvider {
    constructor(overlay) {
        super();
        this.overlay = overlay;
        this.weight = 5;
    }
    async getItems(tab) {
        if (!this.overlay.isSshTab(tab) || !this.overlay.isConnected(tab)) {
            return [];
        }
        return [
            {
                label: 'SFTP 文件管理',
                click: () => this.overlay.open(tab),
            },
        ];
    }
};
exports.SftpTabContextMenu = SftpTabContextMenu;
exports.SftpTabContextMenu = SftpTabContextMenu = __decorate([
    (0, core_1.Injectable)(),
    __metadata("design:paramtypes", [overlay_service_1.SftpOverlayService])
], SftpTabContextMenu);
