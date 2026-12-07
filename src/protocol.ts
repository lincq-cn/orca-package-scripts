export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export type PackageScript = { name: string; command: string }

export type PackageInfo = {
  dir: string
  relativeDir: string
  name: string
  packageManager: PackageManager
  scripts: PackageScript[]
}

/** 扫描结果会随这些设置变化；面板缓存键与 worker 读取共用同一份列表。 */
export const SCAN_SETTING_KEYS = [
  'autoDetect',
  'packageManager',
  'exclude',
  'excludeScripts'
] as const

export type ScanSettings = {
  autoDetect: boolean
  packageManager: PackageManager | 'auto'
  exclude: string[]
  excludeScripts: string[]
}

function splitLines(value: unknown): string[] {
  if (typeof value !== 'string') return []
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

function isPackageManagerSetting(value: unknown): value is PackageManager | 'auto' {
  return (
    typeof value === 'string' &&
    (['auto', 'npm', 'pnpm', 'yarn', 'bun'] as readonly string[]).includes(value)
  )
}

/** worker 执行扫描与面板缓存键共用同一套设置归一化，避免 '' 与 undefined 造成假差异。 */
export function normalizeScanSettings(input: {
  autoDetect: unknown
  packageManager: unknown
  exclude: unknown
  excludeScripts: unknown
}): ScanSettings {
  return {
    autoDetect: input.autoDetect !== false,
    packageManager: isPackageManagerSetting(input.packageManager) ? input.packageManager : 'auto',
    exclude: splitLines(input.exclude),
    excludeScripts: splitLines(input.excludeScripts)
  }
}

export type ScanWarning = { path: string; message: string }

export type ScanResult =
  | {
      ok: true
      workspace: {
        id: string
        name: string
        path: string
        branch: string | null
        hostId: string | null
      }
      packages: PackageInfo[]
      truncated: boolean
      truncatedReason?: 'packages' | 'scripts' | 'time'
      elapsedMs: number
      warnings: ScanWarning[]
    }
  | {
      ok: false
      code: 'unsupported_host' | 'workspace_not_found' | 'scan_failed'
      message: string
    }

export type LocateResult =
  | { ok: true; packageDir: string; matches?: number }
  | { ok: false; message: string }

export type RunResult =
  | { ok: true; terminalId: string; title: string; command: string }
  | {
      ok: false
      code:
        | 'unsupported_host'
        | 'workspace_not_found'
        | 'package_not_found'
        | 'script_not_found'
        | 'run_failed'
      message: string
    }

declare module 'orca' {
  interface PluginRequests {
    /** 不传 workspaceId 时扫描当前聚焦的工作区；branch 覆盖 workspace.list 中可能滞后的分支。 */
    'packageScripts.scan': {
      input:
        | { workspaceId?: string; branch?: string; force?: boolean; locale?: string }
        | undefined
      output: ScanResult
    }
    'packageScripts.run': {
      input: { workspaceId: string; packageDir: string; script: string; locale?: string }
      output: RunResult
    }
    /** 用自定义编辑器里的 package.json 文本定位对应的包，供首次展开使用。 */
    'packageScripts.locate': {
      input: { workspaceId: string; text: string; locale?: string }
      output: LocateResult
    }
  }
}
