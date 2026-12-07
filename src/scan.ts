import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { PackageInfo, PackageManager, PackageScript, ScanWarning } from './protocol'
import { EN_MESSAGES, type ScanMessages } from './i18n'

const PACKAGE_MANAGERS: readonly PackageManager[] = ['npm', 'pnpm', 'yarn', 'bun']

// 管理器优先于距离：先按此顺序找，再在各自内部向上查找。
const LOCKFILES: Record<PackageManager, readonly string[]> = {
  npm: ['package-lock.json'],
  pnpm: ['pnpm-lock.yaml', 'shrinkwrap.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lockb', 'bun.lock']
}

const EXCLUDED_SEGMENTS = new Set(['node_modules', '.vscode-test', '.git'])

const DEFAULT_MAX_PACKAGES = 300
const DEFAULT_MAX_SCRIPTS = 2000
const DEFAULT_TIME_BUDGET_MS = 10_000

export type ScanOptions = {
  root: string
  exclude?: string[]
  excludeScripts?: string[]
  packageManager?: PackageManager | 'auto'
  maxPackages?: number
  maxScripts?: number
  timeBudgetMs?: number
  now?: () => number
  signal?: AbortSignal
  /** Wording for warnings and abort errors; defaults to English. */
  messages?: ScanMessages
}

export type ScanPackagesResult = {
  packages: PackageInfo[]
  truncated: boolean
  truncatedReason?: 'packages' | 'scripts' | 'time'
  elapsedMs: number
  warnings: ScanWarning[]
}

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

type DirectoryNamesCache = Map<string, ReadonlySet<string>>

/**
 * 目录里的文件名集合：扫描时直接复用 readdir 结果，run 时按目录缓存。
 * 一次 readdir 比逐个 lockfile 做 access 少很多系统调用。
 */
async function directoryNames(
  dir: string,
  cache: DirectoryNamesCache
): Promise<ReadonlySet<string>> {
  const cached = cache.get(dir)
  if (cached) return cached
  let names: ReadonlySet<string>
  try {
    names = new Set(await readdir(dir))
  } catch {
    names = new Set<string>()
  }
  cache.set(dir, names)
  return names
}

async function hasLockfile(
  dir: string,
  names: readonly string[],
  cache: DirectoryNamesCache
): Promise<boolean> {
  const entries = await directoryNames(dir, cache)
  return names.some((name) => entries.has(name))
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
  rootPackageManagerField?: unknown,
  directoryCache: DirectoryNamesCache = new Map()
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
      if (await hasLockfile(dir, LOCKFILES[manager], directoryCache)) return manager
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

/** 面板/worker 发给终端的完整命令。以 `-` 开头的脚本名需要 `--` 才能被 npm/yarn 当作名字。 */
export function buildRunCommand(
  packageDir: string,
  packageManager: PackageManager,
  script: string
): string {
  const scriptArg = script.startsWith('-')
    ? `-- ${shellQuote(script)}`
    : shellQuote(script)
  return `cd ${shellQuote(packageDir)} && ${packageManager} run ${scriptArg}`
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
  packageDir: string,
  messages: ScanMessages = EN_MESSAGES.scan
): { ok: true; dir: string } | { ok: false; message: string } {
  const rootDir = path.resolve(root)
  const dir = path.resolve(packageDir)
  const relative = path.relative(rootDir, dir)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { ok: false, message: messages.packageDirOutsideWorkspace }
  }
  for (const segment of relative.split(path.sep)) {
    if (EXCLUDED_SEGMENTS.has(segment) || segment.startsWith('.')) {
      return { ok: false, message: messages.packageDirExcluded(segment) }
    }
  }
  return { ok: true, dir }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isSkippedDirName(name: string): boolean {
  return EXCLUDED_SEGMENTS.has(name) || name.startsWith('.')
}

function toPosixRelative(root: string, dir: string): string {
  return path.relative(root, dir).split(path.sep).join('/')
}

/**
 * 读并解析 package.json；读不到、解析失败或不是对象时返回 undefined，
 * 并把错误记进 warnings。调用方先确认条目存在，因此缺失本身不进入这里。
 */
export async function readPackageJsonFile(
  filePath: string,
  warnings: ScanWarning[],
  messages: ScanMessages = EN_MESSAGES.scan
): Promise<Record<string, unknown> | undefined> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    warnings.push({
      path: filePath,
      message: messages.readPackageJsonFailed(errorMessage(error))
    })
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    warnings.push({
      path: filePath,
      message: messages.parsePackageJsonFailed(errorMessage(error))
    })
    return undefined
  }
  return isPlainObject(parsed) ? parsed : undefined
}

/** 保留 package.json 里的声明顺序，过滤非字符串命令与命中 excludeScripts 的脚本。 */
function collectScripts(
  value: unknown,
  excluders: readonly RegExp[]
): { name: string; command: string }[] {
  if (!isPlainObject(value)) return []
  const scripts: { name: string; command: string }[] = []
  for (const [name, command] of Object.entries(value)) {
    if (typeof command !== 'string') continue
    if (excluders.some((pattern) => pattern.test(command))) continue
    scripts.push({ name, command })
  }
  return scripts
}

function comparePackages(a: PackageInfo, b: PackageInfo): number {
  if (a.relativeDir === b.relativeDir) return 0
  if (a.relativeDir === '') return -1
  if (b.relativeDir === '') return 1
  return a.relativeDir < b.relativeDir ? -1 : 1
}

export type PackageJsonProbe = 'found' | 'none' | 'timeout'

/**
 * 只回答“这棵目录树里有没有 package.json”，不解析、不读脚本。
 * 没有 package.json 的工作区不必再跑完整扫描；超出预算时返回 timeout，
 * 由调用方决定是否继续完整扫描（避免把深层 package.json 误判为不存在）。
 */
export async function probePackageJson(options: {
  root: string
  exclude?: string[]
  timeBudgetMs?: number
  now?: () => number
  signal?: AbortSignal
  messages?: ScanMessages
}): Promise<PackageJsonProbe> {
  const root = path.resolve(options.root)
  const messages = options.messages ?? EN_MESSAGES.scan
  const now = options.now ?? Date.now
  const startedAt = now()
  const timeBudgetMs = options.timeBudgetMs ?? 1_000
  const excludeMatchers = (options.exclude ?? []).map((pattern) => globToRegExp(pattern))
  let timedOut = false

  const visit = async (dir: string): Promise<boolean> => {
    if (options.signal?.aborted) {
      const error = new Error(messages.scanCancelled)
      error.name = 'AbortError'
      throw error
    }
    if (now() - startedAt >= timeBudgetMs) {
      timedOut = true
      return false
    }
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // 读不了目录就不能断言“没有 package.json”；交给完整扫描产出警告。
      timedOut = true
      return false
    }
    const relativeDir = toPosixRelative(root, dir)
    const excluded = excludeMatchers.some((pattern) => pattern.test(relativeDir))
    if (!excluded && entries.some((entry) => entry.name === 'package.json')) return true

    const subdirs = entries
      .filter((entry) => entry.isDirectory() && !isSkippedDirName(entry.name))
      .map((entry) => entry.name)
      .sort()
    for (const name of subdirs) {
      if (await visit(path.join(dir, name))) return true
      if (timedOut) return false
    }
    return false
  }

  if (await visit(root)) return 'found'
  return timedOut ? 'timeout' : 'none'
}

/**
 * 递归扫描工作区里的 package.json，返回带包管理器与过滤后脚本的包列表。
 * 无效/不可读的 package.json 记 warning 后继续；达到上限或时间预算时返回
 * 已收集的部分结果并置 truncated；abort 时抛出“扫描已取消”。
 */
export async function scanPackages(options: ScanOptions): Promise<ScanPackagesResult> {
  const root = path.resolve(options.root)
  const now = options.now ?? Date.now
  const startedAt = now()
  const maxPackages = options.maxPackages ?? DEFAULT_MAX_PACKAGES
  const maxScripts = options.maxScripts ?? DEFAULT_MAX_SCRIPTS
  const timeBudgetMs = options.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS
  const packageManagerSetting = options.packageManager ?? 'auto'
  const messages = options.messages ?? EN_MESSAGES.scan

  const warnings: ScanWarning[] = []
  const excludeMatchers = (options.exclude ?? []).map((pattern) => globToRegExp(pattern))
  const scriptExcluders: RegExp[] = []
  for (const source of options.excludeScripts ?? []) {
    try {
      scriptExcluders.push(new RegExp(source))
    } catch {
      warnings.push({ path: 'settings:excludeScripts', message: messages.invalidRegExp(source) })
    }
  }

  let rootPackageManagerField: unknown
  const directoryCache: DirectoryNamesCache = new Map()

  const packages: PackageInfo[] = []
  let totalScripts = 0
  let truncatedReason: ScanPackagesResult['truncatedReason']
  let stopped = false

  const visit = async (dir: string): Promise<void> => {
    if (stopped) return
    if (options.signal?.aborted) {
      const error = new Error(messages.scanCancelled)
      error.name = 'AbortError'
      throw error
    }
    if (now() - startedAt >= timeBudgetMs) {
      truncatedReason = 'time'
      stopped = true
      return
    }

    // 每个目录只 readdir 一次：既拿子目录，也拿 lockfile 名，避免逐文件 access。
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      warnings.push({ path: dir, message: messages.readDirectoryFailed(errorMessage(error)) })
      return
    }
    // 只有 auto 模式才会向上查 lockfile；显式包管理器时不必保留整棵目录的名字集合。
    const names =
      packageManagerSetting === 'auto'
        ? new Set(entries.map((entry) => entry.name))
        : undefined
    if (names) directoryCache.set(dir, names)

    const relativeDir = toPosixRelative(root, dir)
    const excluded = excludeMatchers.some((pattern) => pattern.test(relativeDir))
    if (!excluded) {
      const hasPackageJson = names
        ? names.has('package.json')
        : entries.some((entry) => entry.name === 'package.json')
      const pkg = hasPackageJson
        ? await readPackageJsonFile(path.join(dir, 'package.json'), warnings, messages)
        : undefined
      if (pkg && dir === root) rootPackageManagerField = pkg.packageManager

      if (pkg) {
        const scripts = collectScripts(pkg.scripts, scriptExcluders)
        if (scripts.length > 0) {
          if (packages.length >= maxPackages) {
            truncatedReason = 'packages'
            stopped = true
            return
          }
          const remaining = maxScripts - totalScripts
          const overBudget = scripts.length > remaining
          const kept = overBudget ? scripts.slice(0, Math.max(remaining, 0)) : scripts
          if (kept.length > 0) {
            packages.push({
              dir,
              relativeDir,
              name: typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name : path.basename(dir),
              packageManager: await resolvePackageManager(
                dir,
                root,
                packageManagerSetting,
                pkg.packageManager,
                rootPackageManagerField,
                directoryCache
              ),
              scripts: kept
            })
            totalScripts += kept.length
          }
          if (overBudget) {
            truncatedReason = 'scripts'
            stopped = true
            return
          }
        }
      }
    }

    const subdirs: string[] = []
    for (const entry of entries) {
      if (entry.isDirectory() && !isSkippedDirName(entry.name)) subdirs.push(entry.name)
    }
    subdirs.sort()
    for (const name of subdirs) {
      await visit(path.join(dir, name))
      if (stopped) return
    }
  }

  await visit(root)

  packages.sort(comparePackages)
  return {
    packages,
    truncated: truncatedReason !== undefined,
    // 未截断时省略该键：plugin.request 的结果按 JSON 校验，显式的 undefined 不合法。
    ...(truncatedReason !== undefined ? { truncatedReason } : {}),
    elapsedMs: now() - startedAt,
    warnings
  }
}
