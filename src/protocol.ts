export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export type PackageInfo = {
  dir: string
  relativeDir: string
  name: string
  packageManager: PackageManager
  scripts: { name: string; command: string }[]
}

export type ScanWarning = { path: string; message: string }

export type ScanResult =
  | {
      ok: true
      workspace: { id: string; name: string; path: string; hostId: string | null }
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
    // 模板遗留声明：Task 4 删除 worker.test.ts、Task 5 替换 panel 之前，
    // 模板的 worker/panel/panel.check 仍引用这些名字，先保留。
    'counter.get': { output: { total: number } }
    'counter.add': { input: { by: number }; output: { total: number } }
    'packageScripts.scan': { input: { workspaceId: string }; output: ScanResult }
    'packageScripts.run': {
      input: { workspaceId: string; packageDir: string; script: string }
      output: RunResult
    }
  }
  interface PluginPanelEvents {
    'counter.changed': { total: number }
  }
}
