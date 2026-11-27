import * as fs from 'fs'
import * as path from 'path'
import { posix as pposix } from 'path'
import {
    Component, Input, Output, EventEmitter, ViewChild, ElementRef,
    ChangeDetectorRef, NgZone, OnDestroy, OnInit, HostListener, Injector,
} from '@angular/core'
import { NotificationsService, PlatformService, MenuItemOptions } from 'tabby-core'
import { RemoteFs } from './remote'
import {
    FsEntry, formatSize, formatDate, formatDuration, sortEntries, basename, extname,
} from '../util'
import { defaultLocalPath, listLocal, mkdirLocal, renameLocal, removeLocal, listDrives, parentLocalPath, existsLocal, isDirectoryLocal } from './local'
import { HistoryStore, historyStore, connectionKey, normalizeLocalPath, normalizeRemotePath, SHARED_LOCAL_KEY } from './history'
import { PeerSessionManager, PeerProfile, PeerConnection } from './peers'
import { writeDiag, findSizeRules } from '../diag'

type Side = 'local' | 'remote'

interface TransferTask {
    id: number
    label: string
    direction: 'up' | 'down'
    total: number
    done: number
    status: 'waiting' | 'running' | 'done' | 'error'
    error?: string
    startedAt?: number
}

interface PromptState {
    visible: boolean
    title: string
    value: string
    mode: 'mkdir' | 'rename'
    side: Side
    entry?: FsEntry
}

/** 一侧的取数端点：本机目录，或某个远程主机（当前标签页 / 左侧选中的其它主机）的目录 */
interface Endpoint {
    kind: 'local' | 'remote'
    fs: RemoteFs|null
    dir: string
    label: string
    /** 用于判断「两侧是否同一主机的同一目录」 */
    key: string
}

let taskSeq = 0

@Component({
    selector: 'sftp-explorer',
    template: `
<div class="sfe-backdrop" (mousedown)="onBackdrop($event)">
  <div class="sfe-panel" (mousedown)="$event.stopPropagation()" (keydown.escape)="close()">

    <!-- 标题栏 -->
    <div class="sfe-head">
      <span class="sfe-logo">
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5"></rect>
          <path d="M1.5 6.2h13"></path>
          <path d="M6.2 6.2v7.3"></path>
        </svg>
      </span>
      <span class="sfe-title">SFTP 资源管理器</span>
      <span class="sfe-conn" *ngIf="hostLabel">{{ hostLabel }}</span>
      <span class="sfe-spacer"></span>
      <span class="sfe-mini" *ngIf="runningLabel">{{ runningLabel }}</span>
      <button class="sfe-icon-btn" title="刷新两侧（Ctrl+R）" (click)="refreshAll()">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.9-4.2"></path>
          <path d="M13.4 2.2v3.2h-3.2"></path>
        </svg>
      </button>
      <button class="sfe-icon-btn" title="关闭（Esc）" (click)="close()">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M4 4l8 8M12 4l-8 8"></path>
        </svg>
      </button>
    </div>

    <!-- 主体：双栏 -->
    <div class="sfe-body">

      <!-- 左侧：来源（本机 / 另一台 SSH 主机） -->
      <section class="sfe-col" [class.sfe-drop]="dropTarget === 'local'"
               (dragover)="onDragOver('local', $event)" (dragleave)="onDragLeave('local', $event)" (drop)="onDrop('local', $event)">
        <div class="sfe-col-head">
          <span class="sfe-src-wrap" [title]="srcTitle">
            <svg class="sfe-src-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3">
              <rect x="1.8" y="2.6" width="12.4" height="8.6" rx="1.2"></rect>
              <path d="M5.6 13.4h4.8M8 11.2v2.2"></path>
            </svg>
            <select class="sfe-src" [value]="srcId"
                    (change)="onSourceChange($event)">
              <option [value]="sharedLocalKey" [selected]="srcId === sharedLocalKey">本机</option>
              <option *ngFor="let p of peerProfiles" [value]="p.id" [selected]="srcId === p.id">{{ peerOptionLabel(p) }}</option>
            </select>
          </span>
          <button class="sfe-icon-btn" title="上级目录" (click)="goUp('local')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M8 12.5V4M4.2 7.8L8 4l3.8 3.8"></path>
            </svg>
          </button>
          <button class="sfe-icon-btn" title="刷新" (click)="refresh('local')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M13 8a5 5 0 1 1-1.7-3.8"></path>
              <path d="M12.9 2.8v2.9H10"></path>
            </svg>
          </button>
          <input class="sfe-path" #leftInput [value]="leftPath" spellcheck="false"
                 (keyup.enter)="navigate('local', leftInput.value)"
                 (keyup.escape)="leftInput.value = leftPath">
          <button class="sfe-icon-btn" [title]="srcIsPeer ? '最近访问的该主机目录' : '最近访问的本地目录'" (click)="showHistoryMenu('local', $event)">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <circle cx="8" cy="8" r="5.6"></circle>
              <path d="M8 4.7V8l2.3 1.5"></path>
            </svg>
          </button>
          <button class="sfe-icon-btn" title="新建文件夹" (click)="openPrompt('mkdir', 'local')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M8 4.5v6M5 7.5h6"></path>
              <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.4"></rect>
            </svg>
          </button>
        </div>

        <div class="sfe-sub">
          <button class="sfe-chip" *ngFor="let q of leftShortcuts" (click)="gotoLeftShortcut(q)">{{ q.label }}</button>
          <button class="sfe-chip warn" *ngIf="leftError && srcIsPeer" (click)="retryPeer()">重试</button>
          <span class="sfe-count">{{ leftList.length }} 项<ng-container *ngIf="leftSel.size"> · 已选 {{ leftSel.size }}</ng-container></span>
        </div>

        <div class="sfe-list">
          <div class="sfe-loading" *ngIf="leftLoading">{{ leftBusyText }}</div>
          <div class="sfe-error" *ngIf="leftError && !leftLoading">{{ leftError }}</div>
          <div class="sfe-empty" *ngIf="!leftLoading && !leftError && !leftList.length">空目录</div>
          <div class="sfe-row sfe-head-row">
            <span class="c-name" (click)="setSort('local', 'name')">名称<ng-container *ngIf="leftSort.key === 'name'">{{ leftSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
            <span class="c-size" (click)="setSort('local', 'size')">大小<ng-container *ngIf="leftSort.key === 'size'">{{ leftSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
            <span class="c-date" (click)="setSort('local', 'date')">修改时间<ng-container *ngIf="leftSort.key === 'date'">{{ leftSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
          </div>

          <div class="sfe-row" *ngFor="let e of leftList"
               [class.sfe-sel]="leftSel.has(e.name)"
               (click)="select('local', e, $event)"
               (dblclick)="openEntry('local', e)"
               (contextmenu)="showMenu($event, 'local', e)"
               draggable="true"
               (dragstart)="onDragStart('local', e, $event)"
               (dragend)="onDragEnd()">
            <span class="c-name">
              <svg class="sfe-ico dir" *ngIf="e.isDirectory" viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
                <path d="M1.6 3.6c0-.6.5-1.1 1.1-1.1h3.4l1.3 1.4h6.9c.6 0 1.1.5 1.1 1.1v7.4c0 .6-.5 1.1-1.1 1.1H2.7c-.6 0-1.1-.5-1.1-1.1V3.6z"></path>
              </svg>
              <svg class="sfe-ico file" *ngIf="!e.isDirectory" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2">
                <path d="M3.5 1.8h5.2l3.8 3.8v8.6H3.5z"></path>
                <path d="M8.7 1.8v3.9h3.8"></path>
              </svg>
              <span class="sfe-nm" [title]="e.name">{{ e.name }}</span>
              <span class="sfe-link" *ngIf="e.isSymlink" title="符号链接">↗</span>
            </span>
            <span class="c-size">{{ e.isDirectory ? '—' : formatSize(e.size) }}</span>
            <span class="c-date">{{ formatDate(e.modified) }}</span>
          </div>
        </div>
      </section>

      <!-- 中间传输按钮 -->
      <div class="sfe-mid">
        <button class="sfe-mid-btn" [title]="toRightTitle" (click)="uploadSelected()" [disabled]="!leftSel.size">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M2 8h11M9.5 4.5L13 8l-3.5 3.5"></path>
          </svg>
        </button>
        <button class="sfe-mid-btn" [title]="toLeftTitle" (click)="downloadSelected()" [disabled]="!remoteSel.size">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M14 8H3M6.5 4.5L3 8l3.5 3.5"></path>
          </svg>
        </button>
      </div>

      <!-- 右侧：远程 -->
      <section class="sfe-col" [class.sfe-drop]="dropTarget === 'remote'"
               (dragover)="onDragOver('remote', $event)" (dragleave)="onDragLeave('remote', $event)" (drop)="onDrop('remote', $event)">
        <div class="sfe-col-head">
          <span class="sfe-tag remote">远程</span>
          <button class="sfe-icon-btn" title="上级目录" (click)="goUp('remote')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M8 12.5V4M4.2 7.8L8 4l3.8 3.8"></path>
            </svg>
          </button>
          <button class="sfe-icon-btn" title="刷新" (click)="refresh('remote')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M13 8a5 5 0 1 1-1.7-3.8"></path>
              <path d="M12.9 2.8v2.9H10"></path>
            </svg>
          </button>
          <input class="sfe-path" #remoteInput [value]="remotePath" spellcheck="false"
                 (keyup.enter)="navigate('remote', remoteInput.value)"
                 (keyup.escape)="remoteInput.value = remotePath">
          <button class="sfe-icon-btn" title="最近访问的远程目录" (click)="showHistoryMenu('remote', $event)">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <circle cx="8" cy="8" r="5.6"></circle>
              <path d="M8 4.7V8l2.3 1.5"></path>
            </svg>
          </button>
          <button class="sfe-icon-btn" title="新建文件夹" (click)="openPrompt('mkdir', 'remote')">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4">
              <path d="M8 4.5v6M5 7.5h6"></path>
              <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.4"></rect>
            </svg>
          </button>
        </div>

        <div class="sfe-sub">
          <button class="sfe-chip" *ngFor="let q of remoteShortcuts" (click)="gotoShortcut(q)">{{ q.label }}</button>
          <span class="sfe-count">{{ remoteList.length }} 项<ng-container *ngIf="remoteSel.size"> · 已选 {{ remoteSel.size }}</ng-container></span>
        </div>

        <div class="sfe-list">
          <div class="sfe-loading" *ngIf="remoteLoading">读取中…</div>
          <div class="sfe-error" *ngIf="remoteError">{{ remoteError }}</div>
          <div class="sfe-empty" *ngIf="!remoteLoading && !remoteError && !remoteList.length">空目录</div>
          <div class="sfe-row sfe-head-row">
            <span class="c-name" (click)="setSort('remote', 'name')">名称<ng-container *ngIf="remoteSort.key === 'name'">{{ remoteSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
            <span class="c-size" (click)="setSort('remote', 'size')">大小<ng-container *ngIf="remoteSort.key === 'size'">{{ remoteSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
            <span class="c-date" (click)="setSort('remote', 'date')">修改时间<ng-container *ngIf="remoteSort.key === 'date'">{{ remoteSort.dir > 0 ? ' ↑' : ' ↓' }}</ng-container></span>
          </div>

          <div class="sfe-row" *ngFor="let e of remoteList"
               [class.sfe-sel]="remoteSel.has(e.name)"
               (click)="select('remote', e, $event)"
               (dblclick)="openEntry('remote', e)"
               (contextmenu)="showMenu($event, 'remote', e)"
               draggable="true"
               (dragstart)="onDragStart('remote', e, $event)"
               (dragend)="onDragEnd()">
            <span class="c-name">
              <svg class="sfe-ico dir" *ngIf="e.isDirectory" viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
                <path d="M1.6 3.6c0-.6.5-1.1 1.1-1.1h3.4l1.3 1.4h6.9c.6 0 1.1.5 1.1 1.1v7.4c0 .6-.5 1.1-1.1 1.1H2.7c-.6 0-1.1-.5-1.1-1.1V3.6z"></path>
              </svg>
              <svg class="sfe-ico file" *ngIf="!e.isDirectory" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2">
                <path d="M3.5 1.8h5.2l3.8 3.8v8.6H3.5z"></path>
                <path d="M8.7 1.8v3.9h3.8"></path>
              </svg>
              <span class="sfe-nm" [title]="e.name">{{ e.name }}</span>
              <span class="sfe-link" *ngIf="e.isSymlink" title="符号链接">↗</span>
            </span>
            <span class="c-size">{{ e.isDirectory ? '—' : formatSize(e.size) }}</span>
            <span class="c-date">{{ formatDate(e.modified) }}</span>
          </div>
        </div>
      </section>
    </div>

    <!-- 底部状态 -->
    <div class="sfe-foot">
      <span class="sfe-foot-text">{{ statusText }}</span>
      <span class="sfe-spacer"></span>
      <div class="sfe-task" *ngIf="activeTask">
        <span class="sfe-task-label" [title]="activeTask.label">{{ activeTask.label }}</span>
        <div class="sfe-bar"><div class="sfe-bar-in" [style.width.%]="taskPercent(activeTask)"></div></div>
        <span class="sfe-task-num">{{ taskPercent(activeTask) }}%</span>
        <span class="sfe-task-speed" *ngIf="taskSpeed(activeTask)">{{ taskSpeed(activeTask) }}</span>
      </div>
      <span class="sfe-queue" *ngIf="queueCount > 0">队列 {{ queueCount }}</span>
    </div>

    <!-- 重命名 / 新建文件夹 -->
    <div class="sfe-dialog-mask" *ngIf="prompt.visible" (mousedown)="cancelPrompt()">
      <div class="sfe-dialog" (mousedown)="$event.stopPropagation()">
        <div class="sfe-dialog-title">{{ prompt.title }}</div>
        <input class="sfe-dialog-input" #promptInput [value]="prompt.value"
               (input)="prompt.value = promptInput.value"
               (keyup.enter)="confirmPrompt()"
               (keyup.escape)="cancelPrompt()">
        <div class="sfe-dialog-actions">
          <button class="sfe-btn" (click)="cancelPrompt()">取消</button>
          <button class="sfe-btn primary" (click)="confirmPrompt()">确定</button>
        </div>
      </div>
    </div>

  </div>
</div>
`,
    styles: [`
:host { display: block; }
.sfe-backdrop {
    position: fixed; inset: 0; z-index: 9200;
    background: rgba(0, 0, 0, .45);
    display: flex; align-items: center; justify-content: center;
    font-family: "Segoe UI", "Microsoft YaHei", Inter, sans-serif;
    font-size: 12.5px; color: #e6e6e6;
    -webkit-font-smoothing: antialiased;
}
.sfe-panel {
    width: 94vw; max-width: 1400px; height: 80vh; min-width: 820px; min-height: 440px;
    background: #1f1f1f; border: 1px solid #3a3a3a; border-radius: 8px;
    box-shadow: 0 28px 70px rgba(0, 0, 0, .65);
    display: flex; flex-direction: column; overflow: hidden;
}
.sfe-head {
    height: 44px; min-height: 44px; display: flex; align-items: center; gap: 8px;
    padding: 0 10px 0 12px; background: #202020; border-bottom: 1px solid #333;
}
.sfe-logo { color: #4aa3f0; display: flex; }
.sfe-title { font-size: 13px; font-weight: 600; letter-spacing: .2px; }
.sfe-conn {
    margin-left: 4px; padding: 1px 8px; border-radius: 10px;
    background: #2b2b2b; border: 1px solid #3a3a3a; color: #9aa0a6;
    font-family: Consolas, "Cascadia Mono", monospace; font-size: 11px;
    max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sfe-spacer { flex: 1; }
.sfe-mini { color: #7fb3e8; font-size: 11px; margin-right: 4px; }
.sfe-icon-btn {
    width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: 1px solid transparent; border-radius: 4px;
    color: #b9bec4; cursor: pointer; padding: 0;
}
.sfe-icon-btn:hover { background: #2e2e2e; border-color: #3d3d3d; color: #fff; }
.sfe-body { flex: 1; display: flex; min-height: 0; }
.sfe-col { flex: 1; min-width: 0; display: flex; flex-direction: column; background: #1f1f1f; position: relative; }
.sfe-col.sfe-drop::after {
    content: ''; position: absolute; inset: 0; pointer-events: none;
    border: 2px dashed #0078d4; border-radius: 4px; background: rgba(0, 120, 212, .08);
}
.sfe-col-head {
    height: 36px; min-height: 36px; display: flex; align-items: center; gap: 5px;
    padding: 0 8px; background: #242424; border-bottom: 1px solid #333;
}
.sfe-tag {
    font-size: 11px; padding: 1px 7px; border-radius: 3px;
    background: #2f3a45; color: #8fc3f0; border: 1px solid #3b4a58;
}
.sfe-tag.remote { background: #2f4038; color: #86d3a6; border-color: #3a5044; }
/* 左侧来源选择器：本机 / 另一台 SSH 主机 */
.sfe-src-wrap {
    display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto;
    height: 24px; padding: 0 4px 0 6px; border-radius: 4px;
    background: #2a3441; border: 1px solid #3b4a58; color: #8fc3f0;
    max-width: 168px;
}
.sfe-src-wrap:hover { border-color: #4d6274; }
.sfe-src-wrap::after {
    content: ''; width: 0; height: 0; margin-left: 2px;
    border-left: 3.5px solid transparent; border-right: 3.5px solid transparent;
    border-top: 4px solid #7fa8c9;
}
.sfe-src-ico { flex: 0 0 13px; width: 13px; height: 13px; }
.sfe-src {
    appearance: none; -webkit-appearance: none;
    height: 20px; max-width: 132px; min-width: 56px;
    background: transparent; border: none; outline: none; cursor: pointer;
    color: #a9d3f5; font-size: 11.5px; padding: 0 2px;
}
.sfe-src option { background: #242424; color: #dfe3e7; }
.sfe-chip.warn { background: #4a2f24; border-color: #6b4230; color: #f0b49a; }
.sfe-path {
    flex: 1; min-width: 0; height: 24px; padding: 0 8px;
    background: #1b1b1b; border: 1px solid #383838; border-radius: 4px;
    color: #d8dce1; font-family: Consolas, "Cascadia Mono", monospace; font-size: 11.5px;
    outline: none;
}
.sfe-path:focus { border-color: #0078d4; background: #191919; }
.sfe-sub {
    height: 26px; min-height: 26px; display: flex; align-items: center; gap: 6px;
    padding: 0 8px; background: #212121; border-bottom: 1px solid #2e2e2e; overflow: hidden;
}
.sfe-chip {
    background: #2a2a2a; border: 1px solid #383838; border-radius: 3px;
    color: #a9b0b7; font-size: 11px; padding: 1px 7px; cursor: pointer;
}
.sfe-chip:hover { background: #333; color: #fff; }
.sfe-count { margin-left: auto; color: #7c8288; font-size: 11px; white-space: nowrap; }
.sfe-list { flex: 1; overflow: auto; }
.sfe-list::-webkit-scrollbar { width: 10px; height: 10px; }
.sfe-list::-webkit-scrollbar-thumb { background: #3a3a3a; border-radius: 5px; }
.sfe-list::-webkit-scrollbar-thumb:hover { background: #4a4a4a; }
.sfe-row {
    display: flex; align-items: center; height: 26px; padding: 0 10px;
    cursor: default; user-select: none; border-bottom: 1px solid #232323;
}
.sfe-row:hover { background: #272727; }
.sfe-row.sfe-sel { background: rgba(0, 120, 212, .38); }
.sfe-row.sfe-sel:hover { background: rgba(0, 120, 212, .48); }
.sfe-head-row {
    position: sticky; top: 0; z-index: 2;
    background: #1c1c1c; color: #8b9197; font-size: 11px; height: 24px;
    border-bottom: 1px solid #333; cursor: pointer;
}
.sfe-head-row:hover { background: #1c1c1c; }
.c-name { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; overflow: hidden; }
.c-size { width: 78px; text-align: right; color: #9098a0; font-family: Consolas, monospace; font-size: 11px; }
.c-date { width: 118px; text-align: right; color: #7f868d; font-family: Consolas, monospace; font-size: 11px; }
/* 图标尺寸必须用 CSS 写死：SVG 的 width/height 属性是 presentation attribute，
   优先级最低，一旦宿主注入任何 svg 的 width/height 规则就会被顶掉，
   SVG 会按 viewBox 比例撑满整个容器。 */
.sfe-ico { flex: 0 0 14px; width: 14px; height: 14px; }
.sfe-icon-btn svg { width: 14px; height: 14px; flex: 0 0 14px; }
.sfe-mid-btn svg { width: 16px; height: 16px; flex: 0 0 16px; }
.sfe-logo svg { width: 16px; height: 16px; flex: 0 0 16px; }
.sfe-ico.dir { color: #e0b341; }
.sfe-ico.file { color: #8e959c; }
.sfe-nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sfe-link { color: #c98be0; font-size: 10px; }
.sfe-loading, .sfe-empty, .sfe-error {
    padding: 18px 12px; color: #767d84; font-size: 12px; text-align: center;
}
.sfe-error { color: #e07a6a; text-align: left; padding: 10px 12px; word-break: break-all; }
.sfe-mid {
    width: 40px; min-width: 40px; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 8px;
    background: #222; border-left: 1px solid #333; border-right: 1px solid #333;
}
.sfe-mid-btn {
    width: 28px; height: 28px; display: flex; align-items: center; justify-content: center;
    background: #2b2b2b; border: 1px solid #3c3c3c; border-radius: 4px;
    color: #cfd4d9; cursor: pointer; padding: 0;
}
.sfe-mid-btn:hover:not(:disabled) { background: #0078d4; border-color: #0078d4; color: #fff; }
.sfe-mid-btn:disabled { opacity: .35; cursor: default; }
.sfe-foot {
    height: 30px; min-height: 30px; display: flex; align-items: center; gap: 10px;
    padding: 0 12px; background: #202020; border-top: 1px solid #333;
    color: #858c93; font-size: 11.5px; overflow: hidden;
}
.sfe-foot-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46%; }
.sfe-task { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sfe-task-label { max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #b7bdc3; }
.sfe-bar { width: 160px; height: 5px; background: #333; border-radius: 3px; overflow: hidden; }
.sfe-bar-in { height: 100%; background: #0078d4; transition: width .15s linear; }
.sfe-task-num { font-family: Consolas, monospace; color: #9aa1a8; }
.sfe-task-speed { font-family: Consolas, monospace; color: #6f9ec9; }
.sfe-queue { color: #6f9ec9; }
.sfe-dialog-mask {
    position: absolute; inset: 0; background: rgba(0, 0, 0, .5);
    display: flex; align-items: center; justify-content: center; z-index: 10;
}
.sfe-dialog {
    width: 360px; background: #262626; border: 1px solid #3d3d3d; border-radius: 6px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, .6); padding: 14px;
}
.sfe-dialog-title { font-size: 12.5px; margin-bottom: 10px; color: #dfe3e7; }
.sfe-dialog-input {
    width: 100%; height: 28px; padding: 0 8px; box-sizing: border-box;
    background: #1b1b1b; border: 1px solid #454545; border-radius: 4px;
    color: #e6e6e6; font-size: 12.5px; outline: none;
}
.sfe-dialog-input:focus { border-color: #0078d4; }
.sfe-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.sfe-btn {
    height: 26px; padding: 0 14px; border-radius: 4px; cursor: pointer;
    background: #333; border: 1px solid #454545; color: #d5d9dd; font-size: 12px;
}
.sfe-btn:hover { background: #3d3d3d; }
.sfe-btn.primary { background: #0078d4; border-color: #0078d4; color: #fff; }
.sfe-btn.primary:hover { background: #1a86dd; }
`],
})
export class SftpExplorerComponent implements OnInit, OnDestroy {
    @Input() terminal: any = null
    @Input() sshSession: any = null
    @Input() hostLabel = ''
    @Output() closed = new EventEmitter<void>()

    @ViewChild('promptInput') promptInput?: ElementRef<HTMLInputElement>

    remote: RemoteFs|null = null

    leftPath = defaultLocalPath()
    remotePath = '/'
    drives = listDrives()
    /** 本机盘符入口（稳定引用，避免每次变更检测重建 DOM） */
    localShortcuts = listDrives().map(d => ({ label: d, path: d }))
    remoteShortcuts = [
        { label: '/', path: '/' },
        { label: '~', path: '.' },
        { label: '/tmp', path: '/tmp' },
        { label: '/etc', path: '/etc' },
    ]

    leftEntries: FsEntry[] = []
    remoteEntries: FsEntry[] = []
    leftLoading = false
    remoteLoading = false
    leftError = ''
    remoteError = ''

    /** 左侧来源：`__local__` = 本机；否则是某个 SSH profile 的 id */
    srcId = SHARED_LOCAL_KEY
    peerProfiles: PeerProfile[] = []
    peerConn: PeerConnection|null = null
    /** 正在建立 peer 连接（区别于「已连上、正在列目录」） */
    peerConnecting = false
    peerShortcuts = [
        { label: '/', path: '/' },
        { label: '~', path: '~' },
        { label: '/tmp', path: '/tmp' },
        { label: '/etc', path: '/etc' },
    ]

    leftSel = new Set<string>()
    remoteSel = new Set<string>()

    leftSort = { key: 'name' as 'name'|'size'|'date', dir: 1 }
    remoteSort = { key: 'name' as 'name'|'size'|'date', dir: 1 }

    dropTarget: Side|null = null
    private dragSide: Side|null = null
    private dragEntries: FsEntry[] = []

    tasks: TransferTask[] = []
    statusText = '双击进入目录；拖拽或点中间箭头传输文件'
    prompt: PromptState = { visible: false, title: '', value: '', mode: 'mkdir', side: 'local' }

    private destroyed = false
    private lastTick = 0
    private keyHandler: ((event: KeyboardEvent) => void)|null = null
    private history: HistoryStore = historyStore()
    private connKey = ''
    private peers: PeerSessionManager|null = null
    private peerToken = 0
    private modalStyleEl: HTMLStyleElement|null = null

    constructor (
        private notifications: NotificationsService,
        private platform: PlatformService,
        private zone: NgZone,
        private cdr: ChangeDetectorRef,
        private injector: Injector,
    ) { }

    ngOnInit (): void {
        this.remote = new RemoteFs(this.sshSession)
        this.connKey = connectionKey(this.terminal)
        this.peers = new PeerSessionManager(this.injector)
        this.keyHandler = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !this.prompt.visible) {
                this.close()
            }
        }
        document.addEventListener('keydown', this.keyHandler)
        void this.loadPeerProfiles()
        void this.initPaths()
    }

    ngOnDestroy (): void {
        this.destroyed = true
        // 关闭面板时把去抖中的历史立即落盘
        this.history.flush()
        // 左侧临时连上的其它主机，用完即断（复用标签页的会话不会被销毁）
        this.peers?.disposeAll()
        try {
            this.modalStyleEl?.remove()
            this.modalStyleEl = null
        } catch {
            // ignore
        }
        if (this.keyHandler) {
            document.removeEventListener('keydown', this.keyHandler)
            this.keyHandler = null
        }
    }

    private async initPaths (): Promise<void> {
        const saved = this.history.get(this.connKey)
        const savedLocal = this.history.get(SHARED_LOCAL_KEY)
        let restoredLocal = false
        let restoredRemote = false

        // ---- 本地：全局共用一份记录，与当前连接无关 ----
        let localTarget = savedLocal.local || defaultLocalPath()
        if (savedLocal.local && await existsLocal(localTarget)) {
            restoredLocal = true
        } else {
            localTarget = defaultLocalPath()
        }
        await this.navigate('local', localTarget)
        // ---- 远程：回到该连接上次离开的目录 ----
        try {
            if (saved.remote) {
                try {
                    this.remoteEntries = await this.remote!.readdir(saved.remote)
                    this.remotePath = saved.remote
                    this.remember('remote', saved.remote)
                    restoredRemote = true
                } catch {
                    // 目录已被删除或权限变化，回落到登录用户的 home
                }
            }

            if (!restoredRemote) {
                const shell = this.terminal?.session
                let cwd = ''
                if (shell && typeof shell.getWorkingDirectory === 'function') {
                    try {
                        cwd = (await shell.getWorkingDirectory()) ?? ''
                    } catch {
                        cwd = ''
                    }
                }
                // SSH 会话一般拿不到工作目录，或者拿到的是根目录；
                // 这两种情况都回落到登录用户的 home，而不是停在 `/`
                if (!cwd || cwd === '/') {
                    cwd = await this.remote!.resolveHome(this.loginUser())
                }
                await this.navigate('remote', cwd || '/')
            }
        } catch (error) {
            this.remoteError = error?.message ?? String(error)
        }

        if (restoredLocal || restoredRemote) {
            const parts: string[] = []
            if (restoredLocal) {
                parts.push('本地目录')
            }
            if (restoredRemote) {
                parts.push('远程目录')
            }
            const suffix = restoredRemote && this.connKey ? `（${this.connKey}）` : ''
            this.statusText = `已恢复上次的${parts.join('与')}${suffix}`
        }
        this.refreshView()
        // 等一帧再量尺寸，用于排查「图标被宿主样式撑大」这类布局问题
        setTimeout(() => this.diagnoseLayout(), 1200)
    }

    // ---------- 左侧来源 ----------

    get sharedLocalKey (): string {
        return SHARED_LOCAL_KEY
    }

    get srcIsPeer (): boolean {
        return this.srcId !== SHARED_LOCAL_KEY
    }

    get leftShortcuts (): { label: string, path: string }[] {
        return this.srcIsPeer ? this.peerShortcuts : this.localShortcuts
    }

    get leftBusyText (): string {
        return this.peerConnecting ? '正在连接远程主机…' : '读取中…'
    }

    get srcTitle (): string {
        if (this.peerConn) {
            return `${this.peerConn.label} · ${this.leftPath}`
        }
        return this.srcIsPeer ? '尚未连接' : '本机文件系统'
    }

    get toRightTitle (): string {
        return this.srcIsPeer ? '复制选中项到右侧主机' : '上传选中项到右侧主机'
    }

    get toLeftTitle (): string {
        return this.srcIsPeer ? '复制选中项到左侧主机' : '下载选中项到本机'
    }

    peerOptionLabel (peer: PeerProfile): string {
        return peer.key && peer.key === this.connKey ? `${peer.name}（当前）` : peer.name
    }

    async loadPeerProfiles (): Promise<void> {
        if (!this.peers) {
            return
        }
        try {
            const list = await this.peers.list()
            if (this.destroyed) {
                return
            }
            this.peerProfiles = list
            this.refreshView()
        } catch (error) {
            writeDiag('peer-list-error', error?.message ?? String(error))
        }
    }

    async onSourceChange (event: Event): Promise<void> {
        const select = event.target as HTMLSelectElement
        const id = select?.value ?? SHARED_LOCAL_KEY
        await this.switchSource(id)
        // 绑定值可能因为失败/竞态没同步回 DOM，这里兜一次
        if (select && select.value !== this.srcId) {
            select.value = this.srcId
        }
    }

    async switchSource (id: string): Promise<void> {
        if (id === this.srcId && (id === SHARED_LOCAL_KEY || this.peerConn)) {
            return
        }
        const peer = id === SHARED_LOCAL_KEY ? null : this.peerProfiles.find(p => p.id === id)
        if (id !== SHARED_LOCAL_KEY && !peer) {
            return
        }

        const token = ++this.peerToken
        this.srcId = id
        this.peerConn = null
        this.leftSel.clear()
        this.leftEntries = []
        this.leftError = ''

        if (!peer) {
            this.peerConnecting = false
            await this.restoreLocalLeft()
            return
        }

        this.leftLoading = true
        this.peerConnecting = true
        this.statusText = `正在连接 ${peer.label}…`
        // 首次连接会弹「主机密钥」确认框，它是 Tabby 的普通弹窗，
        // 默认 z-index 低于本浮层，抬一下层级否则会被挡在下面像卡住
        this.raiseModals()
        this.refreshView()

        try {
            const conn = await this.peers!.acquire(peer)
            if (token !== this.peerToken || this.destroyed) {
                return
            }
            this.peerConn = conn

            // 该主机上次停留的目录（与右侧共用同一套 key：user@host:port）
            const saved = this.history.get(conn.key)
            let opened = false
            if (saved.remote) {
                try {
                    this.leftEntries = await conn.fs.readdir(saved.remote)
                    this.leftPath = saved.remote
                    this.remember('local', saved.remote)
                    this.statusText = `${conn.label}：${saved.remote}`
                    opened = true
                } catch {
                    // 目录没了或权限变化，回落到 home
                }
            }
            if (!opened) {
                const home = await conn.fs.resolveHome(conn.user)
                await this.navigate('local', home)
            }
        } catch (error) {
            if (token !== this.peerToken) {
                return
            }
            const msg = error?.message ?? String(error)
            this.leftError = `无法连接 ${peer.label}：${msg}`
            this.statusText = `连接 ${peer.label} 失败`
            this.notifications.error(`无法连接 ${peer.label}`, msg)
        } finally {
            if (token === this.peerToken) {
                this.peerConnecting = false
                this.leftLoading = false
                this.restoreModals()
                this.refreshView()
            }
        }
    }

    /** 连接期间把 Tabby 的弹窗层级抬到 SFTP 浮层之上（主机密钥确认框要用） */
    private raiseModals (): void {
        if (this.modalStyleEl || typeof document === 'undefined') {
            return
        }
        try {
            const el = document.createElement('style')
            el.setAttribute('data-sfe-modal', '1')
            el.textContent = '.modal{z-index:9600 !important}.modal-backdrop{z-index:9500 !important}'
            document.head.appendChild(el)
            this.modalStyleEl = el
        } catch {
            // 不影响主流程
        }
    }

    private restoreModals (): void {
        const el = this.modalStyleEl
        this.modalStyleEl = null
        if (!el) {
            return
        }
        // 等弹窗关闭动画走完再回落层级
        setTimeout(() => {
            try {
                el.remove()
            } catch {
                // ignore
            }
        }, 1500)
    }

    retryPeer (): void {
        void this.switchSource(this.srcId)
    }

    /** 切回本机时恢复全局记录的本地目录 */
    private async restoreLocalLeft (): Promise<void> {
        this.leftError = ''
        const saved = this.history.get(SHARED_LOCAL_KEY)
        let target = saved.local || defaultLocalPath()
        if (saved.local && !(await existsLocal(target))) {
            target = defaultLocalPath()
        }
        await this.navigate('local', target)
    }

    private async navigatePeer (target: string): Promise<void> {
        const conn = this.peerConn
        if (!conn) {
            this.leftError = '尚未连接到远程主机，点「重试」重新连接'
            this.refreshView()
            return
        }
        this.leftLoading = true
        this.leftError = ''
        this.leftSel.clear()
        this.refreshView()
        try {
            this.leftEntries = await conn.fs.readdir(target)
            this.leftPath = target
            this.remember('local', target)
            this.statusText = `${conn.label}：${target}`
        } catch (error) {
            const msg = error?.message ?? String(error)
            this.leftError = `无法打开 ${target}：${msg}`
            this.notifications.error(`无法打开 ${conn.label} 的目录：${target}`, msg)
        } finally {
            this.leftLoading = false
            this.refreshView()
        }
    }

    async gotoLeftShortcut (q: { label: string, path: string }): Promise<void> {
        if (!this.srcIsPeer) {
            await this.navigate('local', q.path)
            return
        }
        if (q.path === '~') {
            const home = await this.peerConn?.fs.resolveHome(this.peerConn.user)
            if (home) {
                await this.navigate('local', home)
            }
            return
        }
        await this.navigate('local', q.path)
    }

    private diagnoseLayout (): void {
        if (typeof document === 'undefined' || this.destroyed) {
            return
        }
        try {
            const icon = document.querySelector('sftp-explorer .sfe-ico')
            const row = document.querySelector('sftp-explorer .sfe-row:not(.sfe-head-row)')
            if (!icon) {
                writeDiag('layout', { conn: this.connKey, note: '没有找到图标元素' })
                return
            }
            const cs = getComputedStyle(icon as Element)
            const iconBox = icon.getBoundingClientRect()
            const rowBox = row?.getBoundingClientRect()
            // 只有尺寸异常时才去扫全表（Tabby 的样式表规则很多，平时不做这个开销）
            const abnormal = iconBox.width > 40 || iconBox.height > 40
            writeDiag('layout', {
                conn: this.connKey,
                ns: (icon as any).namespaceURI,
                wAttr: icon.getAttribute('width'),
                hAttr: icon.getAttribute('height'),
                cssWidth: cs.width,
                cssHeight: cs.height,
                flex: cs.flex,
                iconBox: `${Math.round(iconBox.width)}x${Math.round(iconBox.height)}`,
                rowBox: rowBox ? `${Math.round(rowBox.width)}x${Math.round(rowBox.height)}` : null,
                rules: abnormal ? findSizeRules(icon) : [],
            })
        } catch (error) {
            writeDiag('layout-error', String(error))
        }
    }

    private loginUser (): string {
        const profile = this.terminal?.profile ?? this.terminal?._profile ?? null
        return profile?.options?.user ?? ''
    }

    // ---------- 列表 ----------

    get leftList (): FsEntry[] {
        return this.applySort(this.leftEntries, this.leftSort)
    }

    get remoteList (): FsEntry[] {
        return this.applySort(this.remoteEntries, this.remoteSort)
    }

    private applySort (entries: FsEntry[], sort: { key: string, dir: number }): FsEntry[] {
        return entries.slice().sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) {
                return a.isDirectory ? -1 : 1
            }
            let result = 0
            if (sort.key === 'size') {
                result = a.size - b.size
            } else if (sort.key === 'date') {
                result = (a.modified ? a.modified.getTime() : 0) - (b.modified ? b.modified.getTime() : 0)
            } else {
                result = a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
            }
            return result * sort.dir
        })
    }

    setSort (side: Side, key: 'name'|'size'|'date'): void {
        const state = side === 'local' ? this.leftSort : this.remoteSort
        if (state.key === key) {
            state.dir = -state.dir
        } else {
            state.key = key
            state.dir = 1
        }
        this.refreshView()
    }

    formatSize (size: number): string { return formatSize(size) }
    formatDate (d: Date|null): string { return formatDate(d) }

    // ---------- 导航 ----------

    async navigate (side: Side, target: string): Promise<void> {
        const p = (target ?? '').trim()
        if (!p) {
            return
        }
        if (side === 'local') {
            // 左侧可能是本机，也可能是另一台 SSH 主机
            if (this.srcIsPeer) {
                await this.navigatePeer(p)
                return
            }
            this.leftLoading = true
            this.leftError = ''
            this.leftSel.clear()
            this.refreshView()
            try {
                this.leftEntries = await listLocal(p)
                this.leftPath = p
                this.remember('local', p)
                this.statusText = `本地：${p}`
            } catch (error) {
                const msg = error?.message ?? String(error)
                this.leftError = `无法打开 ${p}：${msg}`
                this.notifications.error(`无法打开目录：${p}`, msg)
            } finally {
                this.leftLoading = false
                this.refreshView()
            }
            return
        }

        this.remoteLoading = true
        this.remoteError = ''
        this.remoteSel.clear()
        this.refreshView()
        try {
            this.remoteEntries = await this.remote!.readdir(p)
            this.remotePath = p
            this.remember('remote', p)
            this.statusText = `远程：${p}`
        } catch (error) {
            const msg = error?.message ?? String(error)
            this.remoteError = `无法打开 ${p}：${msg}`
            this.notifications.error(`无法打开远程目录：${p}`, msg)
        } finally {
            this.remoteLoading = false
            this.refreshView()
        }
    }

    async refresh (side: Side): Promise<void> {
        if (side === 'local') {
            if (this.srcIsPeer) {
                if (!this.peerConn) {
                    await this.switchSource(this.srcId)
                    return
                }
                await this.navigate('local', this.leftPath || '/')
                return
            }
            // 面板打开期间可能新插了 U 盘 / 新建了映射盘，顺手重算盘符
            this.drives = listDrives()
            this.localShortcuts = this.drives.map(d => ({ label: d, path: d }))
            await this.navigate('local', this.leftPath)
        } else {
            await this.navigate('remote', this.remotePath)
        }
    }

    refreshAll (): void {
        void this.refresh('local')
        void this.refresh('remote')
        // 顺手刷新左侧主机列表（用户可能刚在设置里加了 profile）
        void this.loadPeerProfiles()
    }

    // ---------- 历史记录 ----------

    /** 本机路径用全局键；左侧选中的主机用它的连接键；右侧用当前标签页的连接键 */
    private historyKey (side: Side): string {
        if (side === 'remote') {
            return this.connKey
        }
        return this.srcIsPeer ? (this.peerConn?.key ?? '') : SHARED_LOCAL_KEY
    }

    /** 左侧选中主机时，它其实是一份「远程」记录 */
    private historySide (side: Side): 'local'|'remote' {
        if (side === 'remote') {
            return 'remote'
        }
        return this.srcIsPeer ? 'remote' : 'local'
    }

    private remember (side: Side, target: string): void {
        const key = this.historyKey(side)
        if (!key || !target) {
            return
        }
        this.history.remember(key, this.historySide(side), target)
    }

    /** 路径栏右侧的时钟按钮：列出该侧最近访问过的目录 */
    showHistoryMenu (side: Side, event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        const items: MenuItemOptions[] = []
        const histSide = this.historySide(side)
        const recents = this.history.recents(this.historyKey(side), histSide)
        const current = histSide === 'local' ? normalizeLocalPath(this.leftPath) : normalizeRemotePath(this.leftPath)
        const rightCurrent = normalizeRemotePath(this.remotePath)

        if (!recents.length) {
            items.push({ label: '暂无历史记录', click: () => undefined })
        } else {
            for (const p of recents) {
                const isCurrent = side === 'local' ? p === current : p === rightCurrent
                items.push({
                    label: isCurrent ? `· ${p}` : p,
                    click: () => {
                        void this.navigate(side, p)
                    },
                })
            }
        }
        items.push({ type: 'separator' })
        items.push({
            label: side === 'remote'
                ? '清空该连接的远程路径历史'
                : (this.srcIsPeer ? '清空该主机左侧栏的目录历史' : '清空本地路径历史'),
            click: () => this.clearHistory(side),
        })

        this.platform.popupContextMenu(items, event)
    }

    clearHistory (side: Side): void {
        this.history.forget(this.historyKey(side), this.historySide(side))
        this.statusText = side === 'remote'
            ? '已清空该连接的远程路径历史'
            : (this.srcIsPeer ? '已清空该主机左侧栏的目录历史' : '已清空本地路径历史（所有连接共用）')
        this.refreshView()
    }

    goUp (side: Side): void {
        if (side === 'local' && !this.srcIsPeer) {
            void this.navigate('local', parentLocalPath(this.leftPath))
            return
        }
        const current = side === 'local' ? this.leftPath : this.remotePath
        const parent = pposix.dirname(current || '/')
        void this.navigate(side, parent === '.' ? '/' : parent)
    }

    /** 远程快捷入口；`~` 需要现场解析登录用户 home（SFTP 不展开 ~） */
    async gotoShortcut (q: { label: string, path: string }): Promise<void> {
        if (q.path === '~' || q.label === '~') {
            const home = await this.remote!.resolveHome(this.loginUser())
            await this.navigate('remote', home)
            return
        }
        await this.navigate('remote', q.path)
    }

    async openEntry (side: Side, entry: FsEntry): Promise<void> {
        if (entry.isDirectory) {
            await this.navigate(side, entry.fullPath)
            return
        }
        // 有些服务器不把「映射目录」（符号链接、绑定挂载、autofs 挂载）标成目录，
        // 打开前就地确认一次，避免落到「下载文件」分支而表现为双击没反应 / 报错
        const leftFs = this.srcIsPeer ? this.peerConn?.fs ?? null : null
        const targetIsDir = side === 'remote'
            ? await this.remote!.isDirectoryPath(entry.fullPath)
            : (leftFs ? await leftFs.isDirectoryPath(entry.fullPath) : await isDirectoryLocal(entry.fullPath))
        if (targetIsDir) {
            entry.isDirectory = true
            writeDiag('type-fix', {
                side,
                path: entry.fullPath,
                symlink: entry.isSymlink,
                mode: entry.mode,
                size: entry.size,
            })
            await this.navigate(side, entry.fullPath)
            return
        }
        // 双击文件 = 往另一侧复制
        if (side === 'remote') {
            await this.transferEntries('remote', 'local', [entry])
        } else {
            await this.transferEntries('local', 'remote', [entry])
        }
    }

    // ---------- 选择 ----------

    select (side: Side, entry: FsEntry, event: MouseEvent): void {
        const sel = side === 'local' ? this.leftSel : this.remoteSel
        const list = side === 'local' ? this.leftList : this.remoteList
        if (event.ctrlKey || event.metaKey) {
            if (sel.has(entry.name)) {
                sel.delete(entry.name)
            } else {
                sel.add(entry.name)
            }
        } else if (event.shiftKey && sel.size) {
            const names = list.map(e => e.name)
            let anchor = -1
            for (let i = names.length - 1; i >= 0; i--) {
                if (sel.has(names[i])) {
                    anchor = i
                    break
                }
            }
            const b = names.indexOf(entry.name)
            if (anchor >= 0 && b >= 0) {
                for (let i = Math.min(anchor, b); i <= Math.max(anchor, b); i++) {
                    sel.add(names[i])
                }
            }
        } else {
            sel.clear()
            sel.add(entry.name)
        }
        this.refreshView()
    }

    private selectedOf (side: Side): FsEntry[] {
        const sel = side === 'local' ? this.leftSel : this.remoteSel
        const list = side === 'local' ? this.leftList : this.remoteList
        return list.filter(e => sel.has(e.name))
    }

    // ---------- 右键菜单 ----------

    showMenu (event: MouseEvent, side: Side, entry: FsEntry): void {
        event.preventDefault()
        if (!(side === 'local' ? this.leftSel : this.remoteSel).has(entry.name)) {
            (side === 'local' ? this.leftSel : this.remoteSel).clear()
            ;(side === 'local' ? this.leftSel : this.remoteSel).add(entry.name)
            this.refreshView()
        }

        const items: MenuItemOptions[] = []
        if (entry.isDirectory || entry.isSymlink) {
            items.push({ label: '打开', click: () => this.openEntry(side, entry) })
        }
        if (side === 'local') {
            items.push({ label: this.srcIsPeer ? '复制到右侧主机' : '上传到右侧主机', click: () => this.uploadSelected() })
        } else {
            items.push({ label: this.srcIsPeer ? '复制到左侧主机' : '下载到本机', click: () => this.downloadSelected() })
        }
        items.push({ type: 'separator' })
        items.push({ label: '新建文件夹', click: () => this.openPrompt('mkdir', side) })
        items.push({ label: '重命名', click: () => this.openPrompt('rename', side, entry) })
        items.push({ label: '删除', click: () => this.deleteSelected(side) })
        items.push({ type: 'separator' })
        items.push({ label: '刷新', click: () => this.refresh(side) })
        items.push({ label: '复制路径', click: () => this.copyPath(entry.fullPath) })

        this.platform.popupContextMenu(items, event)
    }

    copyPath (p: string): void {
        try {
            void navigator.clipboard.writeText(p)
            this.statusText = `已复制路径：${p}`
        } catch {
            this.statusText = p
        }
        this.refreshView()
    }

    // ---------- 新建 / 重命名 / 删除 ----------

    openPrompt (mode: 'mkdir'|'rename', side: Side, entry?: FsEntry): void {
        this.prompt = {
            visible: true,
            mode,
            side,
            entry,
            title: mode === 'mkdir' ? '新建文件夹' : `重命名「${entry?.name ?? ''}」`,
            value: mode === 'mkdir' ? '' : (entry?.name ?? ''),
        }
        this.refreshView()
        setTimeout(() => {
            const el = this.promptInput?.nativeElement
            if (el) {
                el.focus()
                if (mode === 'rename') {
                    el.select()
                }
            }
        }, 30)
    }

    cancelPrompt (): void {
        this.prompt.visible = false
        this.refreshView()
    }

    async confirmPrompt (): Promise<void> {
        const name = (this.prompt.value ?? '').trim()
        if (!name) {
            return
        }
        const { mode, side, entry } = this.prompt
        this.prompt.visible = false
        try {
            const remoteSide = this.isRemoteSide(side)
            const fs = this.remoteFsOf(side)
            if (mode === 'mkdir') {
                if (remoteSide) {
                    await fs!.mkdir(pposix.join(this.dirOf(side), name))
                } else {
                    await mkdirLocal(path.join(this.leftPath, name))
                }
                this.statusText = `已创建文件夹：${name}`
            } else if (entry) {
                if (remoteSide) {
                    await fs!.rename(entry.fullPath, pposix.join(this.dirOf(side), name))
                } else {
                    await renameLocal(entry.fullPath, path.join(this.leftPath, name))
                }
                this.statusText = `已重命名：${entry.name} → ${name}`
            }
            await this.refresh(side)
        } catch (error) {
            this.notifications.error('操作失败', error?.message ?? String(error))
        }
        this.refreshView()
    }

    async deleteSelected (side: Side): Promise<void> {
        const entries = this.selectedOf(side)
        if (!entries.length) {
            return
        }
        for (const entry of entries) {
            try {
                if (this.isRemoteSide(side)) {
                    await this.remoteFsOf(side)!.remove(entry)
                } else {
                    await removeLocal(entry.fullPath)
                }
            } catch (error) {
                this.notifications.error(`删除失败：${entry.name}`, error?.message ?? String(error))
            }
        }
        this.statusText = `已删除 ${entries.length} 项`
        ;(side === 'local' ? this.leftSel : this.remoteSel).clear()
        await this.refresh(side)
    }

    // ---------- 传输 ----------

    /**
     * 传输端点。左侧既可能是本机，也可能是另一台 SSH 主机，
     * 所以这里把「本地 ↔ 远程」抽象成两端对称的模型：
     * 本机↔远程、远程↔本机、远程↔远程（主机间直传，不落临时文件）都走同一套逻辑。
     */
    private endpoint (side: Side): Endpoint {
        if (side === 'remote') {
            return {
                kind: 'remote',
                fs: this.remote,
                dir: this.remotePath,
                label: this.hostLabel || '右侧主机',
                key: this.connKey,
            }
        }
        if (this.srcIsPeer && this.peerConn) {
            return {
                kind: 'remote',
                fs: this.peerConn.fs,
                dir: this.leftPath,
                label: this.peerConn.label,
                key: this.peerConn.key,
            }
        }
        return {
            kind: 'local',
            fs: null,
            dir: this.leftPath,
            label: '本机',
            key: SHARED_LOCAL_KEY,
        }
    }

    private isRemoteSide (side: Side): boolean {
        return this.endpoint(side).kind === 'remote'
    }

    private remoteFsOf (side: Side): RemoteFs|null {
        return this.endpoint(side).fs
    }

    private dirOf (side: Side): string {
        return this.endpoint(side).dir
    }

    private joinAt (kind: 'local'|'remote', dir: string, name: string): string {
        return kind === 'local' ? path.join(dir, name) : pposix.join(dir, name)
    }

    uploadSelected (): void {
        const entries = this.selectedOf('local')
        if (!entries.length) {
            return
        }
        void this.transferEntries('local', 'remote', entries)
    }

    downloadSelected (): void {
        const entries = this.selectedOf('remote')
        if (!entries.length) {
            return
        }
        void this.transferEntries('remote', 'local', entries)
    }

    private newTask (label: string, direction: 'up'|'down'): TransferTask {
        const task: TransferTask = {
            id: ++taskSeq,
            label,
            direction,
            total: 0,
            done: 0,
            status: 'waiting',
        }
        this.tasks.push(task)
        this.refreshView()
        return task
    }

    async transferEntries (src: Side, dst: Side, entries: FsEntry[]): Promise<void> {
        if (!entries.length) {
            return
        }
        const from = this.endpoint(src)
        const to = this.endpoint(dst)

        if (from.key && to.key && from.key === to.key && from.dir === to.dir) {
            this.notifications.error('无法复制', '两侧都停在同一个主机的同一个目录')
            return
        }

        for (const ep of [from, to]) {
            if (ep.kind !== 'remote') {
                continue
            }
            try {
                await ep.fs!.connect()
            } catch (error) {
                this.notifications.error('无法建立 SFTP 连接', error?.message ?? String(error))
                return
            }
        }

        const direction: 'up'|'down' = dst === 'remote' ? 'up' : 'down'
        const verb = from.kind === 'local' ? '上传' : (to.kind === 'local' ? '下载' : '复制')
        const visited = new Set<string>()

        for (const entry of entries) {
            const target = this.joinAt(to.kind, to.dir, entry.name)
            const task = this.newTask(`${verb} ${entry.name}`, direction)
            await this.runTask(task, async () => {
                await this.copyEntry(from, to, entry, target, task, visited, 0, true)
            })
        }
        await this.refresh(dst)
    }

    /** 兼容旧入口：本机路径批量上传（拖入窗口文件、双击左侧文件时用） */
    async uploadPaths (paths: string[]): Promise<void> {
        await this.uploadLocalPaths('remote', paths)
    }

    /** 把本机的一批路径传到某一侧的远程主机（左侧也可能是主机） */
    async uploadLocalPaths (side: Side, paths: string[]): Promise<void> {
        const to = this.endpoint(side)
        if (to.kind !== 'remote') {
            return
        }
        try {
            await to.fs!.connect()
        } catch (error) {
            this.notifications.error('无法建立 SFTP 连接', error?.message ?? String(error))
            return
        }
        const from: Endpoint = { kind: 'local', fs: null, dir: '', label: '本机', key: SHARED_LOCAL_KEY }
        for (const p of paths) {
            const stat = await fs.promises.stat(p).catch(() => null)
            if (!stat) {
                continue
            }
            const entry: FsEntry = {
                name: basename(p),
                fullPath: p,
                isDirectory: stat.isDirectory(),
                isSymlink: stat.isSymbolicLink(),
                size: stat.isDirectory() ? 0 : stat.size,
                modified: stat.mtime,
                mode: 0,
            }
            const task = this.newTask(`上传 ${entry.name}`, 'up')
            await this.runTask(task, async () => {
                await this.copyEntry(from, to, entry, this.joinAt(to.kind, to.dir, entry.name), task, new Set<string>(), 0, true)
            })
        }
        await this.refresh(side)
    }

    async downloadEntries (entries: FsEntry[]): Promise<void> {
        await this.transferEntries('remote', 'local', entries)
    }

    private async copyEntry (
        src: Endpoint,
        dst: Endpoint,
        entry: FsEntry,
        target: string,
        task: TransferTask,
        visited: Set<string>,
        depth: number,
        isRoot: boolean,
    ): Promise<void> {
        if (depth > 64) {
            throw new Error('目录层级超过 64 层，可能遇到循环链接')
        }

        if (entry.isDirectory) {
            const id = `${src.kind}:${entry.fullPath}`
            if (visited.has(id)) {
                return
            }
            visited.add(id)

            if (!(await this.existsAt(dst, target))) {
                await this.mkdirAt(dst, target)
            }
            if (isRoot) {
                task.total = await this.sizeAt(src, entry.fullPath)
                task.done = 0
            }
            const children = await this.listAt(src, entry.fullPath)
            for (const child of children) {
                if (child.name === '.' || child.name === '..') {
                    continue
                }
                await this.copyEntry(
                    src, dst, child,
                    this.joinAt(dst.kind, target, child.name),
                    task, visited, depth + 1, false,
                )
            }
            return
        }

        const start = task.done
        await this.copyFileAt(src, dst, entry.fullPath, target, (done, total) => {
            if (isRoot && total !== undefined && total > 0) {
                task.total = total
            }
            this.progressTick(task, start + done)
        })
        task.done = start + Math.max(entry.size, 0)
        this.progressTick(task, task.done)
    }

    private async copyFileAt (
        src: Endpoint,
        dst: Endpoint,
        srcPath: string,
        dstPath: string,
        onProgress: (done: number, total?: number) => void,
    ): Promise<void> {
        const cancelled = () => this.destroyed
        if (src.kind === 'local' && dst.kind === 'remote') {
            await dst.fs!.uploadFile(srcPath, dstPath, onProgress, cancelled)
            return
        }
        if (src.kind === 'remote' && dst.kind === 'local') {
            await src.fs!.downloadFile(srcPath, dstPath, onProgress, cancelled)
            return
        }
        if (src.kind === 'remote' && dst.kind === 'remote') {
            await src.fs!.copyFileTo(dst.fs!, srcPath, dstPath, onProgress, cancelled)
            return
        }
        await fs.promises.copyFile(srcPath, dstPath)
    }

    private async listAt (ep: Endpoint, dir: string): Promise<FsEntry[]> {
        return ep.kind === 'local' ? listLocal(dir) : ep.fs!.readdir(dir)
    }

    private async existsAt (ep: Endpoint, p: string): Promise<boolean> {
        return ep.kind === 'local' ? existsLocal(p) : ep.fs!.exists(p)
    }

    private async mkdirAt (ep: Endpoint, p: string): Promise<void> {
        if (ep.kind === 'local') {
            await fs.promises.mkdir(p, { recursive: true })
            return
        }
        await ep.fs!.mkdir(p)
    }

    private async sizeAt (ep: Endpoint, p: string): Promise<number> {
        return ep.kind === 'local' ? this.sumLocalSize(p) : this.sumRemoteSize(ep.fs!, p)
    }

    private async sumLocalSize (dir: string): Promise<number> {
        let total = 0
        const items = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
        for (const item of items) {
            const full = path.join(dir, item.name)
            if (item.isDirectory()) {
                total += await this.sumLocalSize(full)
            } else {
                total += (await fs.promises.stat(full).catch(() => ({ size: 0 }))).size
            }
        }
        return total
    }

    private async sumRemoteSize (fs: RemoteFs, dir: string, depth = 0): Promise<number> {
        if (depth > 64) {
            return 0
        }
        let total = 0
        const items = await fs.readdir(dir).catch(() => [])
        for (const item of items) {
            if (item.isDirectory) {
                total += await this.sumRemoteSize(fs, item.fullPath, depth + 1)
            } else {
                total += item.size
            }
        }
        return total
    }

    private progressTick (task: TransferTask, done: number, total?: number): void {
        task.done = done
        if (total !== undefined) {
            task.total = total
        }
        const now = Date.now()
        if (now - this.lastTick >= 80) {
            this.lastTick = now
            this.refreshView()
        }
    }

    private async runTask (task: TransferTask, exec: () => Promise<void>): Promise<void> {
        task.status = 'running'
        task.startedAt = Date.now()
        this.refreshView()
        try {
            await exec()
            task.status = 'done'
            if (task.total > 0) {
                task.done = task.total
            }
        } catch (error) {
            task.status = 'error'
            task.error = error?.message ?? String(error)
            this.notifications.error(`${task.label} 失败`, task.error)
        }
        this.refreshView()
    }

    get activeTask (): TransferTask|null {
        return this.tasks.find(t => t.status === 'running') ?? null
    }

    get queueCount (): number {
        return this.tasks.filter(t => t.status === 'waiting').length
    }

    get runningLabel (): string {
        const running = this.tasks.filter(t => t.status === 'running').length
        const waiting = this.queueCount
        if (!running && !waiting) {
            return ''
        }
        return waiting ? `传输中 ${running} · 等待 ${waiting}` : '传输中…'
    }

    taskPercent (task: TransferTask): number {
        if (!task.total) {
            return task.status === 'done' ? 100 : 0
        }
        return Math.min(100, Math.round((task.done / task.total) * 100))
    }

    taskSpeed (task: TransferTask): string {
        if (task.status !== 'running' || !task.startedAt) {
            return ''
        }
        const elapsed = (Date.now() - task.startedAt) / 1000
        if (elapsed <= 0.2) {
            return ''
        }
        const speed = task.done / elapsed
        const remain = speed > 0 && task.total ? (task.total - task.done) / speed : Infinity
        const speedText = `${formatSize(Math.round(speed))}/s`
        return isFinite(remain) ? `${speedText} · 剩余 ${formatDuration(remain * 1000)}` : speedText
    }

    // ---------- 拖拽 ----------

    onDragStart (side: Side, entry: FsEntry, event: DragEvent): void {
        if (!(side === 'local' ? this.leftSel : this.remoteSel).has(entry.name)) {
            (side === 'local' ? this.leftSel : this.remoteSel).clear()
            ;(side === 'local' ? this.leftSel : this.remoteSel).add(entry.name)
        }
        this.dragSide = side
        this.dragEntries = this.selectedOf(side)
        try {
            event.dataTransfer?.setData('text/plain', entry.fullPath)
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = 'copy'
            }
        } catch {
            // ignore
        }
        this.refreshView()
    }

    onDragEnd (): void {
        this.dragSide = null
        this.dragEntries = []
        this.dropTarget = null
        this.refreshView()
    }

    onDragOver (side: Side, event: DragEvent): void {
        event.preventDefault()
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'copy'
        }
        if (this.dropTarget !== side) {
            this.dropTarget = side
        }
    }

    onDragLeave (side: Side, event: DragEvent): void {
        if (!(event.currentTarget as HTMLElement)?.contains(event.relatedTarget as Node)) {
            if (this.dropTarget === side) {
                this.dropTarget = null
            }
        }
    }

    onDrop (side: Side, event: DragEvent): void {
        event.preventDefault()
        this.dropTarget = null
        const files = event.dataTransfer?.files
        if (files && files.length) {
            const paths = this.extractPaths(files)
            if (paths.length) {
                // 拖入系统文件：右侧总是远程；左侧只有选了远程主机时才接收
                if (side === 'remote') {
                    void this.uploadPaths(paths)
                } else if (this.srcIsPeer && this.peerConn) {
                    void this.uploadLocalPaths('local', paths)
                } else {
                    this.notifications.info('拖入本机栏不会覆盖文件，请拖到另一侧上传')
                }
            }
            return
        }
        if (!this.dragSide || this.dragSide === side) {
            return
        }
        // 两侧之间互拖，方向由端点类型自动决定
        void this.transferEntries(this.dragSide, side, this.dragEntries.slice())
    }

    private extractPaths (files: FileList): string[] {
        const result: string[] = []
        for (let i = 0; i < files.length; i++) {
            const file = files[i] as any
            let p: string|undefined
            try {
                // Electron 32+ 移除了 File.path，改用 webUtils
                const electron = require('electron')
                if (electron?.webUtils?.getPathForFile) {
                    p = electron.webUtils.getPathForFile(file)
                }
            } catch {
                // ignore
            }
            if (!p) {
                p = file.path
            }
            if (p) {
                result.push(p)
            }
        }
        return result
    }

    // ---------- 其他 ----------

    onBackdrop (event: MouseEvent): void {
        if (event.target === event.currentTarget) {
            this.close()
        }
    }

    close (): void {
        this.closed.emit()
    }

    get footerText (): string {
        return this.statusText
    }

    refreshView (): void {
        if (this.destroyed) {
            return
        }
        try {
            this.cdr.detectChanges()
        } catch {
            // 组件已销毁时忽略
        }
    }
}
