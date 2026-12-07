// User-facing strings for the Package Scripts plugin.
// English is the default; Orca's UI language decides when to use Chinese.
// The worker has no locale API of its own, so the editor reports `orca.locale` with each
// request and the worker remembers it in storage for status bar scans after a restart.

export type Locale = 'en' | 'zh'

/** Maps an Orca UI language tag (BCP-47) to a supported locale. */
export function resolveLocale(tag: string | undefined | null): Locale {
  return typeof tag === 'string' && /^zh(?:[-_]|$)/i.test(tag.trim()) ? 'zh' : 'en'
}

/** Strings produced while scanning; shared by the worker and direct `scanPackages` callers. */
export type ScanMessages = {
  scanCancelled: string
  packageDirOutsideWorkspace: string
  packageDirExcluded: (segment: string) => string
  readPackageJsonFailed: (detail: string) => string
  parsePackageJsonFailed: (detail: string) => string
  invalidRegExp: (source: string) => string
  readDirectoryFailed: (detail: string) => string
}

/** Strings the worker returns to panels and the status bar. */
export type WorkerMessages = ScanMessages & {
  autoDetectOff: string
  globalWorkspaceSkipped: string
  noOpenWorkspace: string
  workspaceNotFound: (workspaceId: string) => string
  localOnly: string
  noNpmScripts: string
  autoDetectOffSetting: string
  openEditorTimeout: string
  openEditorFailed: (code: string) => string
  opened: string
  packageJsonNotFound: (packageDir: string) => string
  packageJsonNotFoundFor: (text: string) => string
  scriptNotFound: (script: string) => string
  statusBarText: (count: number, truncated: boolean) => string
  statusBarTooltip: string
}

/** Strings rendered by the custom editor. */
export type EditorMessages = {
  scanning: string
  rescan: string
  searchPlaceholder: string
  searchAria: string
  warningSeparator: string
  moreWarnings: (count: number) => string
  runScript: (script: string) => string
  noMatch: (query: string) => string
  moreResults: (count: number) => string
  displayLimit: string
  packagesLimit: (shown: number, remaining: number) => string
  truncated: (reason: 'time' | 'packages' | 'scripts') => string
  badge: (packages: number, scripts: number) => string
  noScriptsTitle: string
  noScriptsBody: string
  unsupportedHost: string
  scanFailed: string
  sameContent: (count: number) => string
  meta: (workspace: string, scripts: number, elapsedMs: number, note: string) => string
}

export type Messages = {
  scan: ScanMessages
  worker: WorkerMessages
  editor: EditorMessages
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm
}

const EN_SCAN: ScanMessages = {
  scanCancelled: 'Scan cancelled',
  packageDirOutsideWorkspace: 'Package folder is outside the workspace',
  packageDirExcluded: (segment) => `Package folder is inside an excluded folder: ${segment}`,
  readPackageJsonFailed: (detail) => `Failed to read package.json: ${detail}`,
  parsePackageJsonFailed: (detail) => `Failed to parse package.json: ${detail}`,
  invalidRegExp: (source) => `Invalid regular expression: ${source}`,
  readDirectoryFailed: (detail) => `Failed to read folder: ${detail}`
}

const ZH_SCAN: ScanMessages = {
  scanCancelled: '扫描已取消',
  packageDirOutsideWorkspace: '包目录不在工作区内',
  packageDirExcluded: (segment) => `包目录位于排除目录中：${segment}`,
  readPackageJsonFailed: (detail) => `读取 package.json 失败：${detail}`,
  parsePackageJsonFailed: (detail) => `package.json 解析失败：${detail}`,
  invalidRegExp: (source) => `无效正则：${source}`,
  readDirectoryFailed: (detail) => `读取目录失败：${detail}`
}

const EN_WORKER: WorkerMessages = {
  ...EN_SCAN,
  autoDetectOff: 'Auto-detect is off. Turn it on in Package Scripts settings.',
  globalWorkspaceSkipped: 'The global workspace is not scanned. Open a specific project.',
  noOpenWorkspace: 'No workspace is open',
  workspaceNotFound: (workspaceId) => `Workspace not found: ${workspaceId}`,
  localOnly: 'Local workspaces only',
  noNpmScripts: 'No npm scripts',
  autoDetectOffSetting: 'Auto-detect is off. Turn it on in Settings.',
  openEditorTimeout: 'Timed out opening the editor',
  openEditorFailed: (code) => `Failed to open the editor (exit code ${code})`,
  opened: 'Opened Package Scripts',
  packageJsonNotFound: (packageDir) => `package.json not found: ${packageDir}`,
  packageJsonNotFoundFor: (text) => `No package.json matches "${text}"`,
  scriptNotFound: (script) => `Script not found: ${script}`,
  statusBarText: (count, truncated) => `${count}${truncated ? '+' : ''} scripts`,
  statusBarTooltip: 'Open Package Scripts'
}

const ZH_WORKER: WorkerMessages = {
  ...ZH_SCAN,
  autoDetectOff: '自动检测已关闭，请打开 Package Scripts 设置开启',
  globalWorkspaceSkipped: '全局工作区不扫描，请打开具体项目',
  noOpenWorkspace: '没有打开的工作区',
  workspaceNotFound: (workspaceId) => `找不到工作区：${workspaceId}`,
  localOnly: '仅支持本地工作区',
  noNpmScripts: '没有 npm scripts',
  autoDetectOffSetting: '自动检测已关闭，请在设置中开启',
  openEditorTimeout: '打开编辑器超时',
  openEditorFailed: (code) => `打开编辑器失败（退出码 ${code}）`,
  opened: '已打开 Package Scripts',
  packageJsonNotFound: (packageDir) => `找不到 package.json：${packageDir}`,
  packageJsonNotFoundFor: (text) => `找不到对应的 package.json：${text}`,
  scriptNotFound: (script) => `找不到脚本：${script}`,
  statusBarText: (count, truncated) => `${count}${truncated ? '+' : ''} 个脚本`,
  statusBarTooltip: '打开 Package Scripts'
}

const EN_EDITOR: EditorMessages = {
  scanning: 'Scanning package.json…',
  rescan: 'Rescan',
  searchPlaceholder: 'Search scripts, commands or packages',
  searchAria: 'Search scripts',
  warningSeparator: ': ',
  moreWarnings: (count) => `${count} more ${plural(count, 'warning', 'warnings')} not shown`,
  runScript: (script) => `Run ${script}`,
  noMatch: (query) => `No scripts match "${query}"`,
  moreResults: (count) => `${count} more; keep typing to narrow it down`,
  displayLimit: 'Display limit reached. Use search to find the remaining scripts.',
  packagesLimit: (shown, remaining) =>
    `Showing ${shown} ${plural(shown, 'package', 'packages')} to stay responsive; ${remaining} more. Use search to find them.`,
  truncated: (reason) => {
    const label =
      reason === 'time'
        ? 'Scan time limit reached'
        : reason === 'packages'
          ? 'Package limit reached'
          : 'Script limit reached'
    return `${label}; results are incomplete.`
  },
  badge: (packages, scripts) =>
    `${packages} ${plural(packages, 'package', 'packages')} · ${scripts} ${plural(scripts, 'script', 'scripts')}`,
  noScriptsTitle: 'No npm scripts',
  noScriptsBody:
    'This workspace has no runnable package.json scripts. Edit package.json, then click refresh in the top-right corner.',
  unsupportedHost: 'Local workspaces only',
  scanFailed: 'Scan failed',
  sameContent: (count) =>
    `${count} package.json files have identical content; expanded the first`,
  meta: (workspace, scripts, elapsedMs, note) =>
    `${workspace} · ${scripts} ${plural(scripts, 'script', 'scripts')} · ${elapsedMs} ms${note ? ` · ${note}` : ''}`
}

const ZH_EDITOR: EditorMessages = {
  scanning: '正在扫描 package.json…',
  rescan: '重新扫描',
  searchPlaceholder: '搜索脚本、命令或包',
  searchAria: '搜索脚本',
  warningSeparator: '：',
  moreWarnings: (count) => `还有 ${count} 条警告未显示`,
  runScript: (script) => `运行 ${script}`,
  noMatch: (query) => `没有匹配“${query}”的脚本`,
  moreResults: (count) => `还有 ${count} 条，继续输入缩小范围`,
  displayLimit: '已达到显示上限，请用搜索查找其余脚本。',
  packagesLimit: (shown, remaining) =>
    `为保持流畅，已显示 ${shown} 个包；还有 ${remaining} 个包，请用搜索查找。`,
  truncated: (reason) => {
    const label =
      reason === 'time'
        ? '扫描时间达到上限'
        : reason === 'packages'
          ? '包数量达到上限'
          : '脚本数量达到上限'
    return `${label}，结果不完整。`
  },
  badge: (packages, scripts) => `${packages} 个包 · ${scripts} 个脚本`,
  noScriptsTitle: '没有 npm scripts',
  noScriptsBody: '当前工作区没有可运行的 package.json 脚本。修改 package.json 后点右上角刷新。',
  unsupportedHost: '仅支持本地工作区',
  scanFailed: '扫描失败',
  sameContent: (count) => `${count} 个 package.json 内容相同，已展开第一个`,
  meta: (workspace, scripts, elapsedMs, note) =>
    `${workspace} · ${scripts} 个脚本 · ${elapsedMs} ms${note ? ` · ${note}` : ''}`
}

export const EN_MESSAGES: Messages = { scan: EN_SCAN, worker: EN_WORKER, editor: EN_EDITOR }
export const ZH_MESSAGES: Messages = { scan: ZH_SCAN, worker: ZH_WORKER, editor: ZH_EDITOR }

/** Returns the message catalog for a locale; English is the fallback. */
export function messagesFor(locale: Locale): Messages {
  return locale === 'zh' ? ZH_MESSAGES : EN_MESSAGES
}
