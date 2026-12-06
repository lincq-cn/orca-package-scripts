// The plugin's own worker. Orca starts it on the panel's first plugin.request and transpiles
// this file when it loads: no build step.
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildRunCommand,
  buildRunTitle,
  isPlainObject,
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function findWorkspace(orca: OrcaWorkerApi, workspaceId: string) {
  const { workspaces } = await orca.host.call('workspace.list')
  return workspaces.find((workspace) => workspace.id === workspaceId)
}

/** `hostId` 为 null 或 `local` 才是本机工作区；`ssh:*` / `runtime:*` 都算远程。 */
function isLocalHost(hostId: string | null | undefined): boolean {
  return hostId === null || hostId === 'local'
}

async function readSettings(orca: OrcaWorkerApi): Promise<ScanSettings> {
  const [packageManager, exclude, excludeScripts] = await Promise.all(
    SCAN_SETTING_KEYS.map((key) => orca.settings.get(key))
  )
  return normalizeScanSettings({ packageManager, exclude, excludeScripts })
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

        const target = await readPackageJsonFile(path.join(dir, 'package.json'), [])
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
            : (await readPackageJsonFile(path.join(root, 'package.json'), []))?.packageManager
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
