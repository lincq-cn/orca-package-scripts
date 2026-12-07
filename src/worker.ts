// The plugin's own worker. Orca starts it when the plugin is enabled and keeps it running
// because the manifest contributes a status bar item. No build step.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildRunCommand,
  buildRunTitle,
  isPlainObject,
  probePackageJson,
  readPackageJsonFile,
  resolvePackageManager,
  scanPackages,
  validatePackageDir
} from './scan'
import {
  normalizeScanSettings,
  SCAN_SETTING_KEYS,
  type RunResult,
  type ScanResult,
  type ScanSettings
} from './protocol'
import { messagesFor, resolveLocale, type Locale } from './i18n'

type ScanOk = Extract<ScanResult, { ok: true }>
type WorkspaceRow = {
  id: string
  name: string
  path: string
  branch: string | null
  hostId: string | null
}
type CachedScan = { key: string; result: ScanOk }
type WorkspaceContext = {
  workspaceId?: string
  branch: string
  displayName?: string
}

const SCAN_CACHE_LIMIT = 8
const PACKAGE_JSON_PROBE_MS = 1_000
const OPEN_EDITOR_TIMEOUT_MS = 10_000
const scanCache = new Map<string, CachedScan>()
/** The focused workspace the status bar item currently describes. */
let statusKey: string | null = null
/** Bumped by every status-bar write or refresh; stale async work checks it before writing. */
let statusSequence = 0
/** Cancels the previous status-bar scan when the focused workspace changes again. */
let statusScanAbort: AbortController | null = null
/**
 * English is the default. The worker has no locale API, so the editor reports `orca.locale`
 * with each request and the value is persisted for status bar scans after a restart.
 */
let pluginLocale: Locale = 'en'
/** A request's locale is authoritative; a slow storage read must not overwrite it. */
let localeFromRequest = false

function rememberLocale(tag: unknown, orca: OrcaWorkerApi): void {
  if (typeof tag !== 'string' || tag.trim() === '') return
  const next = resolveLocale(tag)
  localeFromRequest = true
  if (next === pluginLocale) return
  pluginLocale = next
  void orca.storage.set('locale', next).catch(() => {
    // Persisting the locale is a convenience; a failed write must not fail the request.
  })
}

function statusKeyFor(workspaceId: string, branch: string | null | undefined): string {
  return `${workspaceId}\0${branch ?? ''}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function findWorkspace(
  orca: OrcaWorkerApi,
  workspaceId: string
): Promise<WorkspaceRow | undefined> {
  const { workspaces } = await orca.host.call('workspace.list')
  return workspaces.find((workspace) => workspace.id === workspaceId)
}

/** `hostId` 为 null 或 `local` 才是本机工作区；`ssh:*` / `runtime:*` 都算远程。 */
function isLocalHost(hostId: string | null | undefined): boolean {
  return hostId === null || hostId === 'local'
}

/**
 * Orca's “全局” workspace is the user's home directory. Recursing it would count every
 * project under home (often well over a thousand scripts), which is not a useful status bar
 * number; keep the status bar for real projects.
 */
const HOME_DIR = path.resolve(homedir())

function isGlobalWorkspace(workspacePath: string): boolean {
  return path.resolve(workspacePath) === HOME_DIR
}

/** The status bar only describes local, non-global workspaces. */
function statusBarEligible(workspace: { hostId: string | null | undefined; path: string }): boolean {
  return isLocalHost(workspace.hostId) && !isGlobalWorkspace(workspace.path)
}

async function readSettings(orca: OrcaWorkerApi): Promise<ScanSettings> {
  const [autoDetect, packageManager, exclude, excludeScripts] = await Promise.all([
    orca.settings.get('autoDetect'),
    orca.settings.get('packageManager'),
    orca.settings.get('exclude'),
    orca.settings.get('excludeScripts')
  ])
  return normalizeScanSettings({ autoDetect, packageManager, exclude, excludeScripts })
}

function cacheScan(workspaceId: string, entry: CachedScan): void {
  scanCache.delete(workspaceId)
  scanCache.set(workspaceId, entry)
  while (scanCache.size > SCAN_CACHE_LIMIT) {
    const oldest = scanCache.keys().next().value
    if (oldest === undefined) break
    scanCache.delete(oldest)
  }
}

function emptyScan(workspace: WorkspaceRow, warnings: ScanOk['warnings'] = []): ScanOk {
  return {
    ok: true,
    workspace: {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      branch: workspace.branch,
      hostId: workspace.hostId
    },
    packages: [],
    truncated: false,
    elapsedMs: 0,
    warnings
  }
}

async function scanWorkspace(
  orca: OrcaWorkerApi,
  workspace: WorkspaceRow,
  force: boolean,
  signal?: AbortSignal
): Promise<ScanOk> {
  const messages = messagesFor(pluginLocale).worker
  const settings = await readSettings(orca)
  const key = JSON.stringify([workspace.branch ?? '', settings])
  if (!force) {
    const cached = scanCache.get(workspace.id)
    if (cached?.key === key) return cached.result
  }

  if (!settings.autoDetect) {
    const answer = emptyScan(workspace, [
      { path: 'settings:autoDetect', message: messages.autoDetectOff }
    ])
    return answer
  }

  // 全局工作区是用户主目录，递归扫描只会把整个 home 的项目加在一起；直接跳过。
  if (isGlobalWorkspace(workspace.path)) {
    return emptyScan(workspace, [
      { path: workspace.path, message: messages.globalWorkspaceSkipped }
    ])
  }

  // 先花最多 1 秒确认树里有没有 package.json；没有就不必跑完整扫描。
  const probe = await probePackageJson({
    root: workspace.path,
    exclude: settings.exclude,
    timeBudgetMs: PACKAGE_JSON_PROBE_MS,
    signal,
    messages
  })
  if (probe === 'none') return emptyScan(workspace)

  const result = await scanPackages({
    root: workspace.path,
    exclude: settings.exclude,
    excludeScripts: settings.excludeScripts,
    packageManager: settings.packageManager,
    maxPackages: 300,
    maxScripts: 2000,
    timeBudgetMs: 10_000,
    signal,
    messages
  })
  const answer: ScanOk = {
    ok: true,
    workspace: {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      branch: workspace.branch,
      hostId: workspace.hostId
    },
    ...result
  }
  // 空结果不缓存：新增 package.json 后，重新打开视图或刷新就能立即看到。
  // 1 秒探测已让重复检查保持很低的成本。
  if (answer.packages.length > 0) cacheScan(workspace.id, { key, result: answer })
  else scanCache.delete(workspace.id)
  return answer
}

/** Compares the editor buffer with a package.json on disk, tolerating formatting-only edits. */
function samePackageJson(left: string, right: string): boolean {
  if (left.trim() === right.trim()) return true
  try {
    return JSON.stringify(JSON.parse(left)) === JSON.stringify(JSON.parse(right))
  } catch {
    return false
  }
}

async function locatePackage(
  scan: ScanOk,
  text: string
): Promise<{ dir: string; matches: number } | undefined> {
  let dir: string | undefined
  let matches = 0
  for (const pkg of scan.packages) {
    try {
      const raw = await readFile(path.join(pkg.dir, 'package.json'), 'utf8')
      if (!samePackageJson(raw, text)) continue
      matches += 1
      dir ??= pkg.dir
    } catch {
      // A package that disappeared between scan and locate is simply not a match.
    }
  }
  return dir ? { dir, matches } : undefined
}

async function hideStatusBar(orca: OrcaWorkerApi, token = statusSequence): Promise<void> {
  if (token !== statusSequence) return
  try {
    await orca.host.call('statusBar.update', { id: 'scripts', visible: false })
  } catch {
    // The status bar is a convenience; a host that cannot update it must not break scanning.
  }
}

/** Shows the focused workspace's script count, or hides the item when there is nothing to run. */
async function showScriptCount(
  orca: OrcaWorkerApi,
  scriptCount: number,
  token = statusSequence,
  truncated = false
): Promise<void> {
  if (scriptCount === 0) {
    await hideStatusBar(orca, token)
    return
  }
  if (token !== statusSequence) return
  const messages = messagesFor(pluginLocale).worker
  await orca.host.call('statusBar.update', {
    id: 'scripts',
    visible: true,
    text: messages.statusBarText(scriptCount, truncated),
    tooltip: messages.statusBarTooltip
  })
}

function scriptCountOf(result: ScanOk): number {
  return result.packages.reduce((sum, pkg) => sum + pkg.scripts.length, 0)
}

/**
 * Applies a just-finished scan to the status bar only when it still describes the focused
 * checkout. A scan can outlive a workspace switch, so the context is read again here instead
 * of trusting the one captured when the request started.
 */
async function updateStatusFromScan(orca: OrcaWorkerApi, result: ScanOk): Promise<void> {
  if (!statusBarEligible(result.workspace)) return
  const observed = statusSequence
  let focused: WorkspaceContext | null
  try {
    focused = await orca.host.call('workspace.readContext')
  } catch {
    return
  }
  // A newer refresh owns the status bar now; do not let this older scan overwrite it.
  if (observed !== statusSequence) return
  if (
    focused?.workspaceId !== result.workspace.id ||
    focused.branch !== result.workspace.branch
  ) {
    return
  }
  const token = ++statusSequence
  statusKey = statusKeyFor(result.workspace.id, result.workspace.branch)
  try {
    await showScriptCount(orca, scriptCountOf(result), token, result.truncated)
  } catch (error) {
    if (token !== statusSequence) return
    orca.log(`Package Scripts status bar update failed: ${errorMessage(error)}`)
  }
}

/**
 * Keeps the status bar item present only while the focused workspace has runnable scripts.
 * The worker stays alive because of `contributes.statusBarItems`, so one scan is enough
 * until the workspace, branch or settings change.
 */
async function refreshStatusBar(
  orca: OrcaWorkerApi,
  force = false,
  contextOverride?: WorkspaceContext | null
): Promise<void> {
  const token = ++statusSequence
  const controller = new AbortController()
  statusScanAbort?.abort()
  statusScanAbort = controller
  try {
    // `workspace.changed` already carries the new context. Reading it again can still answer
    // the old workspace for a moment and leave the previous count on screen.
    const context =
      contextOverride === undefined
        ? await orca.host.call('workspace.readContext')
        : contextOverride
    if (token !== statusSequence) return
    if (!context?.workspaceId) {
      statusKey = null
      await hideStatusBar(orca, token)
      return
    }
    const key = statusKeyFor(context.workspaceId, context.branch)
    if (!force && key === statusKey) return
    const changed = key !== statusKey
    statusKey = key

    // Hide the previous workspace's count before the new scan starts. Otherwise a slow scan
    // leaves a stale (sometimes very large) number visible after switching directories.
    if (changed) await hideStatusBar(orca, token)
    if (token !== statusSequence) return

    const workspace = await findWorkspace(orca, context.workspaceId)
    if (token !== statusSequence) return
    if (!workspace || !statusBarEligible(workspace)) {
      // Keep the key for an ineligible-but-known workspace so repeat events short-circuit;
      // a missing workspace must stay uncached in case it appears later.
      statusKey = workspace ? key : null
      await hideStatusBar(orca, token)
      return
    }

    // The context branch is authoritative for the focused checkout; workspace.list can lag.
    const result = await scanWorkspace(
      orca,
      workspace.branch === context.branch ? workspace : { ...workspace, branch: context.branch },
      force,
      controller.signal
    )
    if (token !== statusSequence) return
    await showScriptCount(orca, scriptCountOf(result), token, result.truncated)
  } catch (error) {
    if (token !== statusSequence) return
    statusKey = null
    await hideStatusBar(orca, token)
    orca.log(`Package Scripts status bar update failed: ${errorMessage(error)}`)
  } finally {
    if (statusScanAbort === controller) statusScanAbort = null
  }
}

/** The installed plugin key, derived from `.../plugins/<key>/<hash>/src/worker.ts`. */
function pluginKey(): string {
  try {
    const match = /\/plugins\/([^/]+)\//.exec(decodeURIComponent(new URL(import.meta.url).pathname))
    if (match?.[1]) return match[1]
  } catch {
    // Fall through to the local folder install identity.
  }
  return 'local.package-scripts'
}

function orcaCliPath(): string {
  const configured = process.env.ORCA_CLI_PATH
  if (configured) return configured
  const macApp = '/Applications/Orca.app/Contents/Resources/bin/orca'
  return existsSync(macApp) ? macApp : 'orca'
}

function openWithCli(
  filePath: string,
  messages: ReturnType<typeof messagesFor>['worker']
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const child = spawn(orcaCliPath(), ['plugin', 'open', pluginKey(), '--editor', filePath], {
      stdio: 'ignore'
    })
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(messages.openEditorTimeout))
    }, OPEN_EDITOR_TIMEOUT_MS)
    child.once('error', (error) => finish(error))
    child.once('close', (code) => {
      if (code === 0) finish()
      else finish(new Error(messages.openEditorFailed(String(code ?? 'unknown'))))
    })
  })
}

/** Opens package.json in this plugin's custom editor, without creating any file in the project. */
async function openInEditor(orca: OrcaWorkerApi): Promise<string> {
  const messages = messagesFor(pluginLocale).worker
  const context = await orca.host.call('workspace.readContext')
  if (!context?.workspaceId) throw new Error(messages.noOpenWorkspace)
  const workspace = await findWorkspace(orca, context.workspaceId)
  if (!workspace) throw new Error(messages.workspaceNotFound(context.workspaceId))
  if (!isLocalHost(workspace.hostId)) throw new Error(messages.localOnly)

  const settings = await readSettings(orca)
  if (!settings.autoDetect) throw new Error(messages.autoDetectOffSetting)

  // Workspaces without a root package.json (common in monorepos) still deserve an entry
  // point. Refresh first so a package whose last script was removed is not opened from cache.
  const scan = await scanWorkspace(orca, workspace, true)
  const target = scan.packages[0]
  if (!target) throw new Error(messages.noNpmScripts)
  const packageJson = path.join(target.dir, 'package.json')
  await access(packageJson)
  await openWithCli(packageJson, messages)
  return messages.opened
}

/** Clears worker-scoped caches and status-bar state; also keeps test runs isolated. */
export function resetScanState(): void {
  statusScanAbort?.abort()
  statusScanAbort = null
  scanCache.clear()
  statusKey = null
  statusSequence = 0
  pluginLocale = 'en'
  localeFromRequest = false
}

/**
 * 注册扫描/运行请求、状态栏入口与工作区事件。
 * @Author: lcq
 * @AI: Claude Code | Anthropic
 */
export default function activate(orca: OrcaWorkerApi): void {
  resetScanState()
  orca.panels.handle(
    'packageScripts.scan',
    async (input, context): Promise<ScanResult> => {
      rememberLocale(input?.locale, orca)
      const messages = messagesFor(pluginLocale).worker
      try {
        const focused = await orca.host.call('workspace.readContext')
        const workspaceId = input?.workspaceId ?? focused?.workspaceId
        if (!workspaceId) {
          return { ok: false, code: 'workspace_not_found', message: messages.noOpenWorkspace }
        }
        const workspace = await findWorkspace(orca, workspaceId)
        if (!workspace) {
          return {
            ok: false,
            code: 'workspace_not_found',
            message: messages.workspaceNotFound(workspaceId)
          }
        }
        if (!isLocalHost(workspace.hostId)) {
          return { ok: false, code: 'unsupported_host', message: messages.localOnly }
        }
        // The focused context carries the authoritative branch; workspace.list can lag.
        const contextBranch =
          focused?.workspaceId === workspaceId ? focused.branch : undefined
        const branch = input?.branch ?? contextBranch
        const target =
          branch !== undefined && branch !== workspace.branch
            ? { ...workspace, branch }
            : workspace
        const result = await scanWorkspace(orca, target, input?.force === true, context.signal)
        if (result.ok) void updateStatusFromScan(orca, result)
        return result
      } catch (error) {
        return { ok: false, code: 'scan_failed', message: errorMessage(error) }
      }
    }
  )

  orca.panels.handle(
    'packageScripts.locate',
    async ({ workspaceId, text, locale }) => {
      rememberLocale(locale, orca)
      const messages = messagesFor(pluginLocale).worker
      try {
        const workspace = await findWorkspace(orca, workspaceId)
        if (!workspace) {
          return { ok: false as const, message: messages.workspaceNotFound(workspaceId) }
        }
        if (!isLocalHost(workspace.hostId)) {
          return { ok: false as const, message: messages.localOnly }
        }
        const scan = await scanWorkspace(orca, workspace, false)
        const located = await locatePackage(scan, text)
        return located
          ? {
              ok: true as const,
              packageDir: located.dir,
              ...(located.matches > 1 ? { matches: located.matches } : {})
            }
          : { ok: false as const, message: messages.packageJsonNotFoundFor(text) }
      } catch (error) {
        return { ok: false as const, message: errorMessage(error) }
      }
    }
  )

  orca.panels.handle(
    'packageScripts.run',
    async ({ workspaceId, packageDir, script, locale }): Promise<RunResult> => {
      rememberLocale(locale, orca)
      const messages = messagesFor(pluginLocale).worker
      try {
        const workspace = await findWorkspace(orca, workspaceId)
        if (!workspace) {
          return {
            ok: false,
            code: 'workspace_not_found',
            message: messages.workspaceNotFound(workspaceId)
          }
        }
        if (!isLocalHost(workspace.hostId)) {
          return { ok: false, code: 'unsupported_host', message: messages.localOnly }
        }

        const root = path.resolve(workspace.path)
        const validated = validatePackageDir(root, packageDir, messages)
        if (!validated.ok) {
          return {
            ok: false,
            code: 'package_not_found',
            message: messages.packageJsonNotFound(packageDir)
          }
        }
        const dir = validated.dir

        // Real paths keep a workspace symlink from pointing the reader at a package outside it.
        let realRoot: string
        let realDir: string
        let packageJsonPath: string
        try {
          realRoot = await realpath(root)
          realDir = await realpath(dir)
          packageJsonPath = await realpath(path.join(realDir, 'package.json'))
        } catch {
          return {
            ok: false,
            code: 'package_not_found',
            message: messages.packageJsonNotFound(dir)
          }
        }
        if (
          (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) ||
          !packageJsonPath.startsWith(realRoot + path.sep)
        ) {
          return {
            ok: false,
            code: 'package_not_found',
            message: messages.packageJsonNotFound(dir)
          }
        }

        const target = await readPackageJsonFile(packageJsonPath, [], messages)
        if (!target) {
          return {
            ok: false,
            code: 'package_not_found',
            message: messages.packageJsonNotFound(dir)
          }
        }

        const scripts = target.scripts
        if (
          !isPlainObject(scripts) ||
          !Object.hasOwn(scripts, script) ||
          typeof scripts[script] !== 'string'
        ) {
          return { ok: false, code: 'script_not_found', message: messages.scriptNotFound(script) }
        }

        // 目标就是根包时复用同一个对象，避免重复读文件。
        const rootPackageManagerField =
          dir === root
            ? target.packageManager
            : (await readPackageJsonFile(path.join(root, 'package.json'), [], messages))
                ?.packageManager
        const settings = await readSettings(orca)
        const packageManager = await resolvePackageManager(
          dir,
          root,
          settings.packageManager,
          target.packageManager,
          rootPackageManagerField
        )
        const command = buildRunCommand(dir, packageManager, script)
        const title = buildRunTitle(root, dir, script)
        const { terminalId } = await orca.host.call('terminal.create', {
          workspaceId,
          title,
          command
        })
        // terminal.create opens in the background; bring the new tab to the front.
        try {
          await orca.host.call('terminal.focus', { terminalId })
        } catch (error) {
          orca.log(`Failed to focus terminal ${terminalId}: ${errorMessage(error)}`)
        }

        return { ok: true, terminalId, title, command }
      } catch (error) {
        return { ok: false, code: 'run_failed', message: errorMessage(error) }
      }
    }
  )

  orca.commands.register('packageScripts.open', async () => openInEditor(orca))

  orca.events.on('workspace.changed', ({ context }) => {
    if (!context?.workspaceId) {
      statusSequence += 1
      statusKey = null
      void hideStatusBar(orca)
      return
    }
    // Use the event's context: it is already the new workspace, while readContext can lag.
    void refreshStatusBar(orca, false, context)
  })

  orca.settings.onDidChange((change) => {
    if (!SCAN_SETTING_KEYS.some((key) => key === change.key)) return
    scanCache.clear()
    statusKey = null
    void refreshStatusBar(orca, true)
  })

  // The editor reports Orca's locale; reuse the last one for status bar scans after a restart.
  void (async () => {
    try {
      const saved = await orca.storage.get('locale')
      if (typeof saved === 'string' && !localeFromRequest) {
        pluginLocale = resolveLocale(saved)
      }
    } catch {
      // No stored locale yet: English is the default.
    }
    await refreshStatusBar(orca)
  })()
}
