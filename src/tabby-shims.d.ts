// 最小化的 Tabby 宿主 API 声明。
// 这里只声明本插件真正用到的成员，运行时由 Tabby 的模块桥接提供真实实现。

declare module 'tabby-core' {
    export interface MenuItemOptions {
        type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
        label?: string;
        sublabel?: string;
        enabled?: boolean;
        checked?: boolean;
        submenu?: MenuItemOptions[];
        click?: () => void;
    }

    export class NotificationsService {
        notice (text: string): void;
        info (text: string, details?: string): void;
        error (text: string, details?: string): void;
    }

    export abstract class PlatformService {
        popupContextMenu (menu: MenuItemOptions[], event?: MouseEvent): void;
    }

    export class LogService {
        create (name: string): any;
    }

    export class ConfigService {
        store: any;
        save (): void;
    }

    export class ProfilesService {
        getProfiles (options?: any): Promise<any[]>;
        getConfigProxyForProfile (profile: any, options?: any): any;
    }

    export class HotkeysService {
        hotkey$: any;
        unfilteredHotkey$: any;
    }

    export abstract class BaseSession {
        open: boolean;
        closed$: any;
    }

    export abstract class TabContextMenuItemProvider {
        weight: number;
        abstract getItems (tab: any, tabHeader?: boolean): Promise<MenuItemOptions[]>;
    }

    export interface Profile {
        name?: string;
        type?: string;
        options?: any;
    }
}

declare module 'tabby-terminal' {
    export abstract class TerminalDecorator {
        attach (terminal: any): void;
        detach (terminal: any): void;
    }

    export abstract class BaseTerminalTabComponent<P = any> {
        session: any;
        element: any;
        profile: P;
    }
}
