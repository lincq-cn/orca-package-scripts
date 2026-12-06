import { access } from 'node:fs/promises'
import path from 'node:path'
import type { PackageManager } from './protocol'

const PACKAGE_MANAGERS: readonly PackageManager[] = ['npm', 'pnpm', 'yarn', 'bun']

// 管理器优先于距离：先按此顺序找，再在各自内部向上查找。
const LOCKFILES: Record<PackageManager, readonly string[]> = {
  npm: ['package-lock.json'],
  pnpm: ['pnpm-lock.yaml', 'shrinkwrap.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lockb', 'bun.lock']
}

const EXCLUDED_SEGMENTS = new Set(['node_modules', '.vscode-test', '.git'])

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把 exclude glob 转成匹配相对目录路径的正则。
 * `/**` 结尾时目录本身也算命中；`**` 跨目录，`*` 与 `?` 不跨 `/`。
 */
export function globToRegExp(pattern: string): RegExp {
  let normalized = pattern.replace(/\\/g, '/').trim()
  let suffix = ''
  if (normalized.endsWith('/**')) {
    normalized = normalized.slice(0, -3)
    suffix = '(?:/.*)?'
  }
  // 逐字符扫描，避免对已生成的 `.*` 再做一次 replace。
  let source = ''
  for (let i = 0; i < normalized.length; i++) {
    if (normalized.startsWith('**/', i)) {
      source += '(?:.*/)?'
      i += 2
    } else if (normalized.startsWith('**', i)) {
      source += '.*'
      i += 1
    } else if (normalized[i] === '*') {
      source += '[^/]*'
    } else if (normalized[i] === '?') {
      source += '[^/]'
    } else {
      source += escapeRegExp(normalized[i])
    }
  }
  return new RegExp(`^${source}${suffix}$`)
}

/** package.json 解析结果是否是可当对象用的值。 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 从 `pnpm@9.1.0+sha512...` 这类 packageManager 字段里取管理器名。 */
export function parsePackageManagerField(value: unknown): PackageManager | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.split('@')[0].trim()
  return (PACKAGE_MANAGERS as readonly string[]).includes(name)
    ? (name as PackageManager)
    : undefined
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function hasLockfile(dir: string, names: readonly string[]): Promise<boolean> {
  for (const name of names) {
    if (await fileExists(path.join(dir, name))) return true
  }
  return false
}

/**
 * 决定包用哪个包管理器：显式设置 > 包 packageManager 字段 > 根 packageManager 字段
 * > lockfile（管理器优先，从包目录向上到工作区根，不越界）> npm。
 */
export async function resolvePackageManager(
  packageDir: string,
  root: string,
  setting: PackageManager | 'auto',
  packageManagerField?: unknown,
  rootPackageManagerField?: unknown
): Promise<PackageManager> {
  if (setting !== 'auto') return setting

  const fromPackage = parsePackageManagerField(packageManagerField)
  if (fromPackage) return fromPackage

  const rootDir = path.resolve(root)
  const startDir = path.resolve(packageDir)
  if (startDir !== rootDir) {
    const fromRoot = parsePackageManagerField(rootPackageManagerField)
    if (fromRoot) return fromRoot
  }

  for (const manager of PACKAGE_MANAGERS) {
    let dir = startDir
    while (true) {
      if (await hasLockfile(dir, LOCKFILES[manager])) return manager
      if (dir === rootDir) break
      const parent = path.dirname(dir)
      if (parent === dir) break
      const relative = path.relative(rootDir, parent)
      if (relative.startsWith('..') || path.isAbsolute(relative)) break
      dir = parent
    }
  }
  return 'npm'
}

/** 按 POSIX 单引号规则包住一个值，供 shell 命令使用。 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** 面板/worker 发给终端的完整命令。 */
export function buildRunCommand(
  packageDir: string,
  packageManager: PackageManager,
  script: string
): string {
  return `cd ${shellQuote(packageDir)} && ${packageManager} run ${shellQuote(script)}`
}

/** 终端标题：根包只用脚本名，子包追加相对目录。 */
export function buildRunTitle(root: string, packageDir: string, script: string): string {
  const relativeDir = path
    .relative(path.resolve(root), path.resolve(packageDir))
    .split(path.sep)
    .join('/')
  return relativeDir === '' ? script : `${script} - ${relativeDir}`
}

/**
 * 词法校验运行目标目录：必须在工作区根内，且相对路径任一段不能是
 * node_modules / .vscode-test / .git 或以 `.` 开头的目录。
 */
export function validatePackageDir(
  root: string,
  packageDir: string
): { ok: true; dir: string } | { ok: false; message: string } {
  const rootDir = path.resolve(root)
  const dir = path.resolve(packageDir)
  const relative = path.relative(rootDir, dir)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { ok: false, message: '包目录不在工作区内' }
  }
  for (const segment of relative.split(path.sep)) {
    if (EXCLUDED_SEGMENTS.has(segment) || segment.startsWith('.')) {
      return { ok: false, message: `包目录位于排除目录中：${segment}` }
    }
  }
  return { ok: true, dir }
}
