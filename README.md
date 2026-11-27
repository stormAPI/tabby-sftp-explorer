# SFTP Explorer（自研 Tabby 插件）

给 Tabby 的 SSH 标签页加一个**双栏文件管理器**：左侧可以是本机磁盘，也可以是**另一台已配置的 SSH 主机**，右侧是当前标签页的远程 SFTP，拖拽或双击即可互传。
不依赖任何第三方 SFTP 插件，全部代码在本目录，可自行修改后重新编译。

## 功能

| 分类 | 能力 |
| --- | --- |
| 双栏浏览 | 左侧来源可切换（本机 / 任一 SSH 主机），右侧固定为当前标签页的主机；各自独立导航、排序（名称 / 大小 / 时间）、路径可直接编辑 |
| 左侧来源 | 标题栏下拉框列出所有 SSH profile；选中即后台建连（不进标签页、不弹终端），切回「本机」恢复本地目录 |
| 本地快捷入口 | 自动列出所有盘符，点击切换 |
| 远程快捷入口 | `/`、`~`、`/tmp`、`/etc`（左右两侧都适用） |
| 传输 | 双击文件即传输；拖拽行到对面栏；中间 `→` `←` 按钮传选中项；支持文件夹递归；**主机 ↔ 主机直传**（读一块写一块，不落本地临时文件） |
| 多选 | 单击选中、Ctrl 多选、Shift 范围选择 |
| 文件操作 | 新建文件夹、重命名、删除（目录递归）、复制路径 |
| 进度 | 底部实时进度条 + 百分比 + 速度 + 剩余时间，队列串行执行 |
| 断开保护 | SSH 未连接时拒绝打开并提示；传输失败自动清理半截文件；两侧同一主机同一目录时拒绝复制（避免自我截断） |
| 历史记录 | 本机目录全局共用一份，换 SSH 地址/端口也不变；远程目录按 `user@host:port` 记忆（左侧选中的主机也单独记），下次打开自动回到该位置 |
| 映射目录 | 远程符号链接目录、本地 junction / 目录联接 / 网络映射盘都能识别为目录并正常进入，图标带 `↗` 标记 |
| 入口 | SSH 终端工具栏的 `SFTP` 按钮；标签页右键菜单「SFTP 文件管理」；Esc 关闭 |

## 左侧选择其它 SSH 主机

标题栏左侧的下拉框就是「来源」：

```
[🖥 生产机 ▾] [↑] [⟳] [/opt/app ................] [🕘] [+]
```

- 选项来自 Tabby 的 profile 列表（`type: ssh` 且有 `host`），显示 profile 名称；悬停可看 `user@host:port`
- 选中后插件在后台建连，**不会多开一个标签页**；连上后左侧就是那台机器的文件系统
- 若该主机已经在别的标签页里连着，会**复用那条会话**（`SSHMultiplexerService`），不会重复建连，关面板时也不会把别人的连接关掉
- 自己建的临时连接在关闭面板时自动销毁
- 传输方向自动判断：本机 → 主机=上传，主机 → 本机=下载，主机 → 主机=直传
- 主机间直传时源码和目标码各开一个句柄，`read` 一块 `write` 一块，**不落本地临时文件**，进度按源文件大小计算

### 建连方式（为什么不是 `new SSHSession`）

`tabby-ssh` 只导出 `SSHTabComponent` / `SSHMultiplexerService` / `SFTPSession`，**没有导出 `SSHSession`**，插件无法直接构造连接。但导出的 `SSHTabComponent.prototype.setupOneSession()` 里才去 `new SSHSession(injector, profile)` 并 `start()`，所以这里构造一个只实现它所需成员的「假标签页」（`injector` / `sshMultiplexer` / `profilesService` / `translate` / `write` / `startSpinner` / `stopSpinner` / `attachSessionHandler`），借用这段逻辑拿到不入 UI 的会话：

```ts
const fake = { injector, sshMultiplexer, profilesService, translate, write: () => {}, ... }
const session = await SSHTabComponent.prototype.setupOneSession.call(fake, injector, profile, true)
const fs = new RemoteFs(session)        // 后续与右侧完全同一套 SFTP 封装
```

顺带得到两个好处：跳板机（`jumpHost`）递归建连、密钥 / agent / 密码的完整认证顺序全部由 Tabby 自己处理；`tabby-ssh-autologin` 的默认密码与键盘交互静默应答也照常生效。

### 首次连接的主机密钥确认

连一台从没连过的主机会弹出 Tabby 的「主机密钥」确认框。它是普通 ngb-modal（默认 `z-index: 1055`），会被本浮层（`z-index: 9200`）压在下面，看起来像卡住。插件在连接期间临时插入一条样式把 `.modal` / `.modal-backdrop` 抬到 9600 / 9500，连接结束后自动移除，确认框就能正常显示。

若 30 秒仍未连上（例如服务器要求一次性验证码、而插件侧无法交互），会中止并提示「请先在标签页里连接一次」——先在普通标签页完成一次认证，之后左侧选中该主机即可直接连上。

## 映射目录（符号链接 / 挂载点）

服务器上把别处的目录映射过来很常见（`ln -s`、bind mount、autofs、NAS 共享），Windows 上还有 junction 与网络映射盘。这类目录有两个坑：

1. **SFTP 的 `readdir` 只标「这项是链接」，不给目标类型**，于是指向目录的链接看起来是文件，双击会走下载分支，表现为「进不去」。
2. `stat` 的实现不统一：有的服务器跟随链接直接返回目录类型，有的仍返回 Symlink。

处理方式：

- `readdir` 之后对每个链接补一次 `stat`；若结果仍是 Symlink（服务器不跟随），再用 `readdir` 探测，能列出内容即判定为目录。并发上限 6，30 个链接的目录不会有明显延迟。
- 双击时再就地确认一次（`isDirectoryPath` / `isDirectoryLocal`），即使类型判断完全失效也能进入目录而不是下载；修正行为会写进 `sftp-explorer-diag.log` 的 `type-fix` 记录。
- 链接保留 `isSymlink` 标记：**删除时只 `unlink` 链接本身，绝不递归删除它指向的真实内容**。
- 递归上传/下载有 64 层上限，并记录已访问的真实路径，防止自引用链接把传输卡死。


## 实现要点

- **不 import `tabby-ssh`**：SFTP 侧直接对 `terminal.sshSession.openSFTP()` 做鸭子类型调用。左侧其它主机需要用 `require('tabby-ssh')` 取 `SSHTabComponent`（只在用户真正切换来源时才加载，失败会明确报错），两条路径互不影响。
- **传输端点抽象**：左右两侧统一成 `{ kind: 'local' | 'remote', fs, dir, key }`，`copyEntry` 递归时按 `kind` 组合决定走 `uploadFile` / `downloadFile` / `copyFileTo`，所以「左本地」「左远程」不需要两套代码。
- **Angular JIT**：组件使用内联 `template`，与 Tabby 内置插件的构建产物形态一致（`__decorate` + 运行时模板编译），因此不需要 pug / scss / webpack。
- **构建极简**：`tsc` 直接把 `src/` 编译成 CommonJS 到 `dist/`，产物约 135 KB。
- **模块桥接**：`@angular/core`、`@angular/common`、`tabby-core`、`tabby-terminal` 在运行时由 Tabby 的 `cachedBuiltinModules` 提供，编译依赖只用于取类型。
- **SFTP 读写**：`SFTPSession.open/read/write/close`，读写块 256 KB；上传用 `OPEN_WRITE|OPEN_CREATE|OPEN_TRUNC`。

## 目录结构

```
src/
├── index.ts                 插件入口（NgModule + providers）
├── tabby-shims.d.ts         宿主 API 的最小类型声明
├── util.ts                  格式化与排序
├── diag.ts                  渲染诊断（把 computed style 写到独立日志）
└── sftp/
    ├── explorer.component.ts  双栏 UI（模板 + 样式 + 业务）
    ├── overlay.service.ts     浮层的创建/销毁（按终端实例）
    ├── decorator.ts           工具栏按钮注入（TerminalDecorator）
    ├── tab-menu.ts            标签页右键菜单入口
    ├── history.ts             按连接记忆路径（落盘 + 最近访问列表）
    ├── peers.ts               左侧其它 SSH 主机的 profile 列表 / 建连 / 释放
    ├── remote.ts              远程 SFTP 封装（含远程→远程直传）
    └── local.ts               本地 fs 封装
```

## 构建

```powershell
git clone https://github.com/<你的用户名>/tabby-sftp-explorer.git
cd tabby-sftp-explorer
npm install          # 仅首次：typescript + @angular 类型
npm run build        # 输出 dist/
```

## 安装 / 更新

**方式一：直接下载 Release（推荐）**

到 [Releases](https://github.com/stormAPI/tabby-sftp-explorer/releases) 下载 `tabby-sftp-explorer-manual.zip`，解压后得到 `tabby-sftp-explorer` 目录，整个目录放进：

```
%APPDATA%\tabby\plugins\node_modules\
```

**方式二：自己编译**

```bash
npm install && npm run build
```

然后把 `package.json` 和 `dist/` 复制到：

```
%APPDATA%\tabby\plugins\node_modules\tabby-sftp-explorer\
```

两种方式装完都要完全退出并重启 Tabby。Tabby 的插件发现逻辑是扫描 `plugins/node_modules`，目录名以 `tabby-` 开头且带 `package.json` 即被识别，不需要在 `plugins/package.json` 里声明。

## 打开时的默认路径

**第一优先级是历史记录**：本地栏回到全局记录的目录（与当前连的是哪台机器无关），远程栏回到该 `user@host:port` 上次离开的目录。只有当对应记录不存在、或目录已经不存在（本地被删、远程被删或无权限）时，才走下面的默认逻辑：

| 侧 | 默认落点 | 来源 |
| --- | --- | --- |
| 本机 | 当前系统用户目录（`C:\Users\<你>`） | `os.homedir()`，取不到才退回 `C:\` |
| 远程（右侧） | 登录用户 home | 优先用终端的工作目录；SSH 一般拿不到或拿到 `/`，此时先读 `/etc/passwd` 精确解析，失败再按平台常见位置探测 |
| 远程（左侧选中的主机） | 该主机上次停留的目录，没有则登录用户 home | 同上，按 `user@host:port` 取历史 |

**远端解析顺序**（SFTP 不展开 `~`，Tabby 的 `SFTPSession` 也没暴露 `realpath`，所以只能这样）：

1. `/etc/passwd` 里该用户的第 6 列 —— Linux `/root`、`/home/xxx`，macOS `/var/root`、`/Users/xxx` 全在里面，自定义 home 也能拿到
2. 探测：`/home/<user>` → `/Users/<user>` → `/root` → `/var/root` → `/Users` → `/home` → `~`
3. 都不行才落 `/`

> macOS 的坑：`/home` 目录是存在的（automounter 用），但里面是空的。如果只探测 `/home`，macOS 会错误地停在 `/home` 而不是 `/Users/<user>`，所以 passwd 解析优先，且 `/Users` 排在 `/home` 前面。

## 历史记录

存在 `%APPDATA%\tabby\sftp-explorer-history.json`（macOS：`~/Library/Application Support/tabby/`，Linux：`~/.config/tabby/`），与 `config.yaml` 同级。

```json
{
  "version": 1,
  "connections": {
    "__local__": {
      "local": "D:\\work\\proj",
      "localRecents": ["D:\\work\\proj", "D:\\work"],
      "updatedAt": 1761200000000
    },
    "root@192.168.1.20:22": {
      "remote": "/opt/app",
      "remoteRecents": ["/opt/app", "/var/www", "/etc"],
      "updatedAt": 1761200000000
    }
  }
}
```

- **本地路径只有一份**，存在固定键 `__local__` 下：换 IP、换端口、换账号，左侧都回到同一个目录，最近访问列表也共用
- **远程路径按 `user@host:port` 分开**：同一台机器的不同端口（宿主机 22 与容器映射的 2222）各记各的；不同账号也分开，因为 home 不同
- **升级自动迁移**：旧版把本地路径也存在各连接里，首次加载会把「最近使用的那条」搬到 `__local__`，并清掉各连接里的 `local` / `localRecents`
- **每次导航成功都会记**，写盘做 300 ms 去抖，关闭面板时立即 flush
- **写盘前与磁盘合并**：多个 Tabby 窗口同时写不会互相覆盖
- **上限 300 个连接、每侧 15 条最近路径**，超出按 `updatedAt` 淘汰最旧的；`__local__` 不参与淘汰
- **文件损坏 / 无写权限时静默降级**为「无历史」，不影响面板打开
- 清空方式：路径栏右侧的时钟按钮 → 左侧「清空本地路径历史」（全局）、右侧「清空该连接的远程路径历史」，或直接删掉这个 json

## 排错

**先看插件有没有被加载**：`%APPDATA%\tabby\sftp-explorer-load.log`
每次 Tabby 启动且本插件被扫描到时，会追加一行 `2026-10-23T... loaded pid=1234`。
> Tabby 渲染进程的 `console.*` **不会**写进 `%APPDATA%\tabby\log.txt`（实测 log.txt 里连 `Starting with plugins` 都没有），所以不能靠日志判断。

- 有 loaded 记录但工具栏没按钮：确认标签页是 SSH 且已连接；按钮由轮询（250ms × 40 次）+ MutationObserver 注入到 `<terminal-toolbar>` 内的 `.content`。
- 没有 loaded 记录：插件未被扫描到——检查目录名是否以 `tabby-` 开头、`package.json` 的 `keywords` 是否含 `tabby-plugin`。
- 兜底入口：右键任意 SSH 标签页 → 「SFTP 文件管理」（走 `TabContextMenuItemProvider`，与工具栏注入互相独立）。
- 点按钮报「无法打开 SFTP 面板」：多为模板 JIT 编译错误，通知里会带信息。
- **双击目录没反应 / 变成下载**：先看 `%APPDATA%\tabby\sftp-explorer-diag.log` 有没有 `type-fix` 记录；有说明服务器给的类型不对，插件已自动纠正（这条只做记录）。仍然进不去就是目录权限问题，通知里会写原因。

## 测试

```powershell
npm run build
npm run check     # 7 套离线测试，107 项，不依赖 Tabby
```

| 套件 | 覆盖 |
| --- | --- |
| `di-test` | DI 元数据、组件模板 JIT 编译、NgModule 编译 |
| `ui-test` | jsdom 还原真实工具栏结构，验证按钮注入 / 点击 / 幂等 / 移除 |
| `home-test` | Linux、macOS、读不到 passwd、自定义 home 等 10 种场景 |
| `history-test` | 连接键、召回、重启持久化、多窗口合并写入、文件损坏降级 |
| `link-test` | 远程链接目录识别（stat 跟随 / 不跟随）、删除只 unlink、双击进目录 |
| `local-link-test` | Windows junction、映射目录、盘符可读 |
| `peer-test` | 左侧其它主机：profile 过滤、假标签页建连、复用会话不误销毁、四种传输组合（含主机间直传与同目录拒绝） |


### 血案记录 3：文件列表图标被撑成几百像素

**症状**：列表里的文件夹/文件图标变成整列大小，黄色文件夹和灰色文件图标糊在一起，文件名被挤得看不见，但表头、行高、分栏都正常。

**原因**：SVG 的 `width="14" height="14"` 是 **presentation attribute**，在 CSS 层叠里等同作者样式表的**最低优先级**——宿主（Tabby）只要有任意一条作用于 `svg` 的 `width` / `height` 规则，就能把它顶掉。宽度一失效，SVG 就按 `viewBox="0 0 16 16"` 的 1:1 比例撑满父容器 `.c-name`（`flex: 1`）的宽度，于是变成一个几百像素的正方形；而 `.sfe-row` 是固定 `height: 26px` 且不裁剪，巨大的图标就溢出去盖住相邻行。

**为什么之前没人发现**：颜色规则（`.sfe-ico.dir { color: #e0b341 }`）走的是 class 选择器，优先级够高，所以图标颜色一直正常，只有尺寸失守——看起来就像"布局坏了"而不是"样式没加载"。

**修复**：所有内联 SVG 的尺寸都写进 CSS，用 class 选择器压住元素选择器：

```css
.sfe-ico       { flex: 0 0 14px; width: 14px; height: 14px; }
.sfe-icon-btn svg { width: 14px; height: 14px; flex: 0 0 14px; }
.sfe-mid-btn  svg { width: 16px; height: 16px; flex: 0 0 16px; }
.sfe-logo     svg { width: 16px; height: 16px; flex: 0 0 16px; }
```

另给 `.c-name` 加 `overflow: hidden` 兜底，避免将来任何子元素失控溢出到别的行。

**验证**：`tools/render-check.js --hostile` 会生成一个注入了 `svg { width: 100%; height: 100% }` 的对照页（模拟宿主样式），`--old` 还原修复前的 CSS。用 Edge 无头模式各截一张图即可复现问题与确认修复：

```powershell
node tools/render-check.js --hostile --old   # 修复前：图标撑满
node tools/render-check.js --hostile         # 修复后：14px 正常
```

**诊断**：每次打开面板 1.2 秒后，会把第一个图标的 `namespaceURI`、`width/height` 属性、computed style、实际盒尺寸写进 `%APPDATA%\tabby\sftp-explorer-diag.log`；只有尺寸异常（>40px）时才会额外扫描全部样式表，列出所有给它设过宽高的匹配规则——能直接指认是哪条宿主规则在捣乱。

### 血案记录 2：工具栏按钮不出现

**原因**：选择器写错。Tabby 1.0.230 的工具栏是 Angular 组件 `<terminal-toolbar>`，**宿主元素上没有 `.terminal-toolbar` 这个 class**，按钮作为投影内容放在它内部的 `.content` 里。原来 `querySelector('.terminal-toolbar')` 永远返回 null，`installButton()` 一直返回 false → 轮询 10 秒后静默放弃。

**修复**：按 `terminal-toolbar .content` → `terminal-toolbar` → `.terminal-toolbar .content` → `.terminal-toolbar` → `.btn-toolbar` 依次尝试，并保留首次匹配。

**防回归**：`tools/ui-test.js` 用 jsdom 还原真实 DOM 结构（`<terminal-toolbar>` + 内部 `.content`），验证注入、点击、幂等、detach、非 SSH 标签页不注入共 6 项。`npm run check` 会同时跑 DI 与 DOM 两套。

### 血案记录 1：NG0204 → Tabby 进安全模式

**症状**：启动时弹出「Tabby 不能使用您的插件启动，因此本次会话中禁用了所有第三方插件」，所有第三方插件（含无关的）一起被停用。`log.txt` 里**什么都没有**——错误发生在渲染进程的 Angular 引导阶段，只打在 DevTools 控制台。

**原因**：`SftpOverlayService` / `SftpExplorerDecorator` / `SftpTabContextMenu` 三个类忘了加 `@Injectable()`。

TypeScript 只在**类本身带装饰器**时才发射 `design:paramtypes`。没有它，`emitDecoratorMetadata: true` 也不起作用，Angular JIT 拿不到构造函数参数类型，报：

```
NG0204: Can't resolve all parameters for SftpExplorerDecorator: (?).
```

`TerminalDecorator` 是 multi provider，由 `tabby-terminal` 在启动时立即实例化 → 异常冒泡到 `bootstrap()` 的 catch → 进入 safe mode（只保留 `isBuiltin` 插件）。

**规则**：任何带构造函数注入的类都必须加 `@Injectable()`（组件除外，`@Component` 已足够）。仅继承 `TerminalDecorator` / `TabContextMenuItemProvider` 不算——父类的元数据不会继承给子类。

**自检**：`npm run check`（`tools/di-test.js`）用真实的 `@angular/core` 起 Injector，逐个 `injector.get()` 所有 provider，并强制编译组件模板与 NgModule。改完代码先跑它，能挡住大部分启动崩溃，不用反复重启 Tabby。

> 插件目录 `%APPDATA%\tabby\plugins\node_modules` 里残留着 Angular 13.4.0（早期 terminus 插件留下的）。真实运行时 Tabby 用 `cachedBuiltinModules` 桥接 `@angular/*`，不受影响；但脚本里直接 require 会出现双实例并报 `NG0203`，所以 `di-test.js` 强制把 `@angular/*` 指向工程内的 15.2.10。
