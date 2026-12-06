// The plugin's own worker. Orca starts it on the panel's first plugin.request and transpiles
// this file when it loads: no build step.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildRunCommand,
  buildRunTitle,
  isPlainObject,
  resolvePackageManager,
  scanPackages,
  validatePackageDir
} from './scan'
import type { PackageManager, RunResult, ScanResult } from './protocol'

type PluginSettings = {
  packageManager: PackageManager | 'auto'
  exclude: string[]
  excludeScripts: string[]
}

const PACKAGE_MANAGER_SETTINGS: readonly (PackageManager | 'auto')[] = [
  'auto',
  'npm',
  'pnpm',
  'yarn',
  'bun'
]

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function findWorkspace(orca: OrcaWorkerApi, workspaceId: string) {
  const { workspaces } = await orca.host.call('workspace.list')
  return workspaces.find((workspace) => workspace.id === workspaceId)
}

/** `hostId` 为 null 或 `local` 才是本机工作区；`ssh:*` / `runtime:*` 都算远程。 */
function isLocalHost(hostId: string | null): boolean {
  return hostId === null || hostId === 'local'
}

function isPackageManagerSetting(value: unknown): value is PackageManager | 'auto' {
  return (
    typeof value === 'string' &&
    (PACKAGE_MANAGER_SETTINGS as readonly string[]).includes(value)
  )
}

/** 多行设置按行拆分：去首尾空白、丢弃空行。 */
function splitLines(value: unknown): string[] {
  if (typeof value !== 'string') return []
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

async function readSettings(orca: OrcaWorkerApi): Promise<PluginSettings> {
  const [packageManager, exclude, excludeScripts] = await Promise.all([
    orca.settings.get('packageManager'),
    orca.settings.get('exclude'),
    orca.settings.get('excludeScripts')
  ])
  return {
    packageManager: isPackageManagerSetting(packageManager) ? packageManager : 'auto',
    exclude: splitLines(exclude),
    excludeScripts: splitLines(excludeScripts)
  }
}

/** 读并解析 package.json；读不到、不是 JSON 或不是对象时返回 null。 */
async function readPackageJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 注册 packageScripts.scan 与 packageScripts.run 两个面板请求处理器。
 * @Author: lcq
 * @AI: Claude Code | Anthropic
 */
export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle(
    'packageScripts.scan',
    async ({ workspaceId }, context): Promise<ScanResult> => {
      try {
        const workspace = await findWorkspace(orca, workspaceId)
        if (!workspace) {
          return {
            ok: false,
            code: 'workspace_not_found',
            message: `找不到工作区：${workspaceId}`
          }
        }
        if (!isLocalHost(workspace.hostId)) {
          return { ok: false, code: 'unsupported_host', message: '仅支持本地工作区' }
        }

        const settings = await readSettings(orca)
        const result = await scanPackages({
          root: workspace.path,
          exclude: settings.exclude,
          excludeScripts: settings.excludeScripts,
          packageManager: settings.packageManager,
          maxPackages: 300,
          maxScripts: 2000,
          timeBudgetMs: 10_000,
          signal: context.signal
        })

        return {
          ok: true,
          workspace: {
            id: workspace.id,
            name: workspace.name,
            path: workspace.path,
            hostId: workspace.hostId
          },
          ...result
        }
      } catch (error) {
        return { ok: false, code: 'scan_failed', message: errorMessage(error) }
      }
    }
  )

  orca.panels.handle(
    'packageScripts.run',
    async ({ workspaceId, packageDir, script }): Promise<RunResult> => {
      try {
        const workspace = await findWorkspace(orca, workspaceId)
        if (!workspace) {
          return {
            ok: false,
            code: 'workspace_not_found',
            message: `找不到工作区：${workspaceId}`
          }
        }
        if (!isLocalHost(workspace.hostId)) {
          return { ok: false, code: 'unsupported_host', message: '仅支持本地工作区' }
        }

        const root = path.resolve(workspace.path)
        const validated = validatePackageDir(root, packageDir)
        if (!validated.ok) {
          return {
            ok: false,
            code: 'package_not_found',
            message: `找不到 package.json：${packageDir}`
          }
        }
        const dir = validated.dir

        const target = await readPackageJson(path.join(dir, 'package.json'))
        if (!target) {
          return {
            ok: false,
            code: 'package_not_found',
            message: `找不到 package.json：${dir}`
          }
        }

        const scripts = target.scripts
        if (
          !isPlainObject(scripts) ||
          !Object.hasOwn(scripts, script) ||
          typeof scripts[script] !== 'string'
        ) {
          return { ok: false, code: 'script_not_found', message: `找不到脚本：${script}` }
        }

        // 目标就是根包时复用同一个对象，避免重复读文件。
        const rootPackageManagerField =
          dir === root
            ? target.packageManager
            : (await readPackageJson(path.join(root, 'package.json')))?.packageManager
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

        return { ok: true, terminalId, title, command }
      } catch (error) {
        return { ok: false, code: 'run_failed', message: errorMessage(error) }
      }
    }
  )
}
