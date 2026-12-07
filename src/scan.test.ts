import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildRunCommand,
  buildRunTitle,
  globToRegExp,
  parsePackageManagerField,
  probePackageJson,
  resolvePackageManager,
  scanPackages,
  shellQuote,
  validatePackageDir
} from './scan'
import * as main from './worker'
import { resolveLocale } from './i18n'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-pkg-scripts-'))
  tempDirs.push(dir)
  return dir
}

async function touch(filePath: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, '')
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(value))
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

let workerRoot: string

// worker scan / run 测试共用同一份临时 fixture，避免依赖 Task 6 的静态目录。
beforeEach(async () => {
  workerRoot = await makeTempDir()
  await writeJson(path.join(workerRoot, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .' }
  })
  await writeJson(path.join(workerRoot, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })
  await writeJson(path.join(workerRoot, 'packages', 'legacy', 'package.json'), {
    name: 'legacy',
    scripts: { legacy: 'node legacy.js' }
  })
  await writeJson(path.join(workerRoot, 'packages', 'other', 'package.json'), {
    name: 'other',
    scripts: { other: 'node other.js' }
  })
})

function localWorkspace(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'w1',
    kind: 'folder',
    name: 'fixture',
    path: workerRoot,
    branch: 'main',
    hostId: 'local',
    ...overrides
  }
}

test('globToRegExp 支持 *、**，且 /** 能匹配目录本身', () => {
  assert.equal(globToRegExp('packages/*').test('packages/app'), true)
  assert.equal(globToRegExp('packages/*').test('packages/app/sub'), false)
  assert.equal(globToRegExp('packages/legacy/**').test('packages/legacy'), true)
  assert.equal(globToRegExp('packages/legacy/**').test('packages/legacy/app'), true)
  assert.equal(globToRegExp('**/fixtures/**').test('a/fixtures/b'), true)
})

test('buildRunTitle 根包不带后缀，非根包带相对目录', () => {
  assert.equal(buildRunTitle('/repo', '/repo', 'build'), 'build')
  assert.equal(buildRunTitle('/repo', '/repo/packages/app', 'dev'), 'dev - packages/app')
})

test('parsePackageManagerField 取 @ 前的名字，未知值返回 undefined', () => {
  assert.equal(parsePackageManagerField('pnpm@9.1.0+sha512.abc'), 'pnpm')
  assert.equal(parsePackageManagerField('yarn@4.1.0'), 'yarn')
  assert.equal(parsePackageManagerField('unknown@1.0.0'), undefined)
  assert.equal(parsePackageManagerField(42), undefined)
})

test('shellQuote 按 POSIX 单引号规则转义', () => {
  assert.equal(shellQuote("a'b"), "'a'\\''b'")
  assert.equal(buildRunCommand('/tmp/app', 'pnpm', 'dev'), "cd '/tmp/app' && pnpm run 'dev'")
  assert.equal(buildRunCommand('/tmp/app', 'npm', 'dev').startsWith("cd '/tmp/app' && "), true)
})

test('以 - 开头的脚本名用 -- 分隔，避免被 npm/yarn 当成选项', () => {
  assert.equal(
    buildRunCommand('/tmp/app', 'npm', '-dash'),
    "cd '/tmp/app' && npm run -- '-dash'"
  )
})

test('validatePackageDir 拒绝越界与 node_modules', () => {
  assert.deepEqual(validatePackageDir('/repo', '/repo/packages/app'), {
    ok: true,
    dir: '/repo/packages/app'
  })
  assert.equal(validatePackageDir('/repo', '/repo/../etc').ok, false)
  assert.equal(validatePackageDir('/repo', '/repo/node_modules/x').ok, false)
})

test('resolvePackageManager 优先 packageManager 字段，其次根字段，再 lockfile', async () => {
  // 包字段 yarn@4.1.0 + 根 package-lock.json → 'yarn'
  const rootA = await makeTempDir()
  const pkgA = path.join(rootA, 'packages', 'app')
  await mkdir(pkgA, { recursive: true })
  await touch(path.join(rootA, 'package-lock.json'))
  assert.equal(await resolvePackageManager(pkgA, rootA, 'auto', 'yarn@4.1.0'), 'yarn')

  // 包无字段、根字段 bun@1.1.0 + 根 package-lock.json → 'bun'
  const rootB = await makeTempDir()
  const pkgB = path.join(rootB, 'packages', 'app')
  await mkdir(pkgB, { recursive: true })
  await touch(path.join(rootB, 'package-lock.json'))
  assert.equal(await resolvePackageManager(pkgB, rootB, 'auto', undefined, 'bun@1.1.0'), 'bun')

  // 包无字段、无根字段、根 pnpm-lock.yaml → 'pnpm'
  const rootC = await makeTempDir()
  const pkgC = path.join(rootC, 'packages', 'app')
  await mkdir(pkgC, { recursive: true })
  await touch(path.join(rootC, 'pnpm-lock.yaml'))
  assert.equal(await resolvePackageManager(pkgC, rootC, 'auto'), 'pnpm')

  // 包无字段、无根字段、根 package-lock.json + 包内 pnpm-lock.yaml → 'npm'（管理器优先）
  const rootD = await makeTempDir()
  const pkgD = path.join(rootD, 'packages', 'app')
  await mkdir(pkgD, { recursive: true })
  await touch(path.join(rootD, 'package-lock.json'))
  await touch(path.join(pkgD, 'pnpm-lock.yaml'))
  assert.equal(await resolvePackageManager(pkgD, rootD, 'auto'), 'npm')

  // setting 'bun' → 'bun'
  assert.equal(await resolvePackageManager(pkgD, rootD, 'bun'), 'bun')

  // 空目录 → 'npm'
  const empty = await makeTempDir()
  assert.equal(await resolvePackageManager(empty, empty, 'auto'), 'npm')
})

test('resolvePackageManager 向上查找 lockfile 但不到工作区根之外', async () => {
  // root/packages/app 无 lockfile，root 有 yarn.lock → 'yarn'
  const root = await makeTempDir()
  const pkg = path.join(root, 'packages', 'app')
  await mkdir(pkg, { recursive: true })
  await touch(path.join(root, 'yarn.lock'))
  assert.equal(await resolvePackageManager(pkg, root, 'auto'), 'yarn')

  // 工作区根之外有 yarn.lock，不应被采用 → 'npm'
  const outer = await makeTempDir()
  const innerRoot = path.join(outer, 'workspace')
  const innerPkg = path.join(innerRoot, 'packages', 'app')
  await mkdir(innerPkg, { recursive: true })
  await touch(path.join(outer, 'yarn.lock'))
  assert.equal(await resolvePackageManager(innerPkg, innerRoot, 'auto'), 'npm')
})

test('probePackageJson 快速判断树里有没有 package.json', async () => {
  const root = await makeTempDir()
  await mkdir(path.join(root, 'node_modules', 'hidden'), { recursive: true })
  await writeJson(path.join(root, 'node_modules', 'hidden', 'package.json'), {})
  assert.equal(await probePackageJson({ root }), 'none')

  await writeJson(path.join(root, 'packages', 'app', 'package.json'), {})
  assert.equal(await probePackageJson({ root }), 'found')
})

test('probePackageJson 超出预算时返回 timeout', async () => {
  const root = await makeTempDir()
  let tick = 0
  const now = () => tick++
  assert.equal(await probePackageJson({ root, timeBudgetMs: 1, now }), 'timeout')
})

test('scanPackages 递归发现包，跳过 node_modules、隐藏目录和符号链接', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .', test: 'node --test' }
  })
  await writeJson(path.join(root, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })
  await writeJson(path.join(root, 'node_modules', 'dep', 'package.json'), {
    name: 'dep',
    scripts: { build: 'noop' }
  })
  await writeJson(path.join(root, '.hidden', 'package.json'), {
    name: 'hidden',
    scripts: { build: 'noop' }
  })
  await symlink(root, path.join(root, 'loop'), 'dir')
  await mkdir(path.join(root, 'broken'), { recursive: true })
  await writeFile(path.join(root, 'broken', 'package.json'), '{')

  const result = await scanPackages({ root })

  assert.deepEqual(
    result.packages.map((p) => p.relativeDir),
    ['', 'packages/app']
  )
  assert.deepEqual(
    result.packages[0].scripts.map((s) => s.name),
    ['build', 'test']
  )
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0].path, /broken\/package\.json$/)
  assert.equal(result.truncated, false)
})

test('scanPackages 应用 exclude glob 与 excludeScripts 正则', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .' }
  })
  await writeJson(path.join(root, 'packages', 'legacy', 'package.json'), {
    name: 'legacy',
    scripts: { dev: 'vite' }
  })
  await writeJson(path.join(root, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })

  const excludeOnly = await scanPackages({ root, exclude: ['packages/legacy/**'] })
  assert.deepEqual(
    excludeOnly.packages.map((p) => p.relativeDir),
    ['', 'packages/app']
  )

  const excludeScriptsOnly = await scanPackages({ root, excludeScripts: ['^vite'] })
  assert.deepEqual(
    excludeScriptsOnly.packages.map((p) => p.relativeDir),
    ['']
  )

  const both = await scanPackages({
    root,
    exclude: ['packages/legacy/**'],
    excludeScripts: ['^vite']
  })
  assert.deepEqual(
    both.packages.map((p) => p.relativeDir),
    ['']
  )
  assert.deepEqual(
    both.packages[0].scripts.map((s) => s.name),
    ['build']
  )
})

test('scanPackages 忽略非对象 scripts，不崩溃', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'array-scripts', 'package.json'), {
    name: 'array-scripts',
    scripts: []
  })
  await writeJson(path.join(root, 'string-scripts', 'package.json'), {
    name: 'string-scripts',
    scripts: 'build'
  })
  await writeJson(path.join(root, 'null-scripts', 'package.json'), {
    name: 'null-scripts',
    scripts: null
  })

  const result = await scanPackages({ root })
  assert.deepEqual(result.packages, [])
  assert.deepEqual(result.warnings, [])
})

test('scanPackages 跳过不可读的 package.json 并记 warning', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .' }
  })
  await mkdir(path.join(root, 'dangling'), { recursive: true })
  await symlink(
    path.join(root, 'dangling', 'missing.json'),
    path.join(root, 'dangling', 'package.json')
  )

  const result = await scanPackages({ root })
  assert.deepEqual(
    result.packages.map((p) => p.relativeDir),
    ['']
  )
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0].path, /dangling\/package\.json$/)
})

test('scanPackages 按上限截断并给出原因', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .', test: 'node --test' }
  })
  await writeJson(path.join(root, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })

  const byPackages = await scanPackages({ root, maxPackages: 1 })
  assert.equal(byPackages.truncated, true)
  assert.equal(byPackages.truncatedReason, 'packages')
  assert.deepEqual(
    byPackages.packages.map((p) => p.relativeDir),
    ['']
  )

  const byScripts = await scanPackages({ root, maxScripts: 1 })
  assert.equal(byScripts.truncated, true)
  assert.equal(byScripts.truncatedReason, 'scripts')
  const scriptCount = byScripts.packages.reduce((total, p) => total + p.scripts.length, 0)
  assert.equal(scriptCount, 1)
  assert.deepEqual(
    byScripts.packages[0].scripts.map((s) => s.name),
    ['build']
  )

  const byTime = await scanPackages({ root, timeBudgetMs: 0 })
  assert.equal(byTime.truncated, true)
  assert.equal(byTime.truncatedReason, 'time')
  assert.deepEqual(byTime.packages, [])
  assert.ok(byTime.elapsedMs >= 0)
})

test('scanPackages 响应 abort signal', async () => {
  const root = await makeTempDir()
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .' }
  })
  await assert.rejects(() => scanPackages({ root, signal: AbortSignal.abort() }), /Scan cancelled/)
})

test('worker scan 找不到工作区时返回 workspace_not_found', async () => {
  const host = mockHost({ results: { 'workspace.list': { workspaces: [], truncated: false } } })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'missing' })
  assert.deepEqual(result, {
    ok: false,
    code: 'workspace_not_found',
    message: 'Workspace not found: missing'
  })
  await worker.deactivate()
})

test('worker scan 拒绝远程工作区', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'folder',
            name: 'remote',
            path: '/remote',
            branch: 'main',
            hostId: 'ssh:dev'
          }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (result.ok) assert.fail('远程工作区不应被扫描')
  assert.equal(result.code, 'unsupported_host')
  assert.equal(result.message, 'Local workspaces only')
  await worker.deactivate()
})

test('worker scan 为聚焦工作区刷新状态栏脚本数', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [localWorkspace()],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!result.ok) assert.fail('本地工作区应扫描成功')
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: true,
    text: '4 scripts',
    tooltip: 'Open Package Scripts'
  })
  await worker.deactivate()
})

test('resolveLocale 只把中文标签映射为 zh', () => {
  assert.equal(resolveLocale('zh-CN'), 'zh')
  assert.equal(resolveLocale('zh-Hans'), 'zh')
  assert.equal(resolveLocale('zh'), 'zh')
  assert.equal(resolveLocale('en-US'), 'en')
  assert.equal(resolveLocale('ja-JP'), 'en')
  assert.equal(resolveLocale(undefined), 'en')
})

test('worker 按 Orca 语言返回中文文案', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', {
    workspaceId: 'w1',
    locale: 'zh-CN'
  })
  if (!result.ok) assert.fail('本地工作区应扫描成功')
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: true,
    text: '4 个脚本',
    tooltip: '打开 Package Scripts'
  })
  const located = await worker.request('packageScripts.locate', {
    workspaceId: 'w1',
    text: 'nothing matches this',
    locale: 'zh-CN'
  })
  assert.deepEqual(located, {
    ok: false,
    message: '找不到对应的 package.json：nothing matches this'
  })
  await worker.deactivate()
})

test('workspace.changed 使用事件 context 隐藏无脚本工作区', async () => {
  const emptyRoot = await makeTempDir()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          localWorkspace(),
          localWorkspace({ id: 'w2', name: 'empty', path: emptyRoot })
        ],
        truncated: false
      },
      // Deliberately stale: the event context is the only reliable source after a switch.
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const initial = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!initial.ok) assert.fail('首次扫描应成功')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: true,
    text: '4 scripts',
    tooltip: 'Open Package Scripts'
  })

  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'w2',
      branch: 'main',
      displayName: 'empty',
      terminals: []
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: false
  })
  await worker.deactivate()
})

test('全局工作区（用户主目录）不显示状态栏脚本数', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [localWorkspace({ name: '全局', path: homedir() })],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: '',
        displayName: '全局',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: false
  })
  await worker.deactivate()
})

test('worker scan 没有 package.json 时直接返回空结果', async () => {
  const root = await makeTempDir()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [localWorkspace({ path: root })],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'empty',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  assert.equal(result.ok, true)
  if (result.ok) assert.deepEqual(result.packages, [])
  await worker.deactivate()
})

test('worker scan autoDetect 关闭时不扫描', async () => {
  const host = mockHost({
    settings: { autoDetect: false },
    results: {
      'workspace.list': {
        workspaces: [localWorkspace()],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.deepEqual(result.packages, [])
    assert.match(result.warnings[0]?.message ?? '', /Auto-detect is off/)
  }
  await worker.deactivate()
})

test('worker scan 全局工作区直接返回提示，不递归扫描', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [localWorkspace({ name: '全局', path: homedir() })],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: '',
        displayName: '全局',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.deepEqual(result.packages, [])
    assert.match(result.warnings[0]?.message ?? '', /global workspace is not scanned/i)
  }
  await worker.deactivate()
})

test('worker scan 无 workspaceId 时使用聚焦 context 的分支', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace({ branch: 'main' })], truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'feature',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', undefined)
  if (!result.ok) assert.fail('聚焦工作区应扫描成功')
  assert.equal(result.workspace.branch, 'feature')
  await worker.deactivate()
})

test('worker scan 无脚本时隐藏状态栏', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    },
    settings: { excludeScripts: '.*' }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!result.ok) assert.fail('扫描应成功')
  assert.equal(result.packages.length, 0)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: false
  })
  await worker.deactivate()
})

test('worker scan 强制刷新后更新状态栏计数', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'main',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const first = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!first.ok) assert.fail('首次扫描应成功')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: true,
    text: '4 scripts',
    tooltip: 'Open Package Scripts'
  })

  await writeJson(path.join(workerRoot, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: {}
  })
  const second = await worker.request('packageScripts.scan', {
    workspaceId: 'w1',
    force: true
  })
  if (!second.ok) assert.fail('强制扫描应成功')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), {
    id: 'scripts',
    visible: true,
    text: '3 scripts',
    tooltip: 'Open Package Scripts'
  })
  await worker.deactivate()
})

test('worker scan 用请求分支覆盖滞后的 workspace.list', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace({ branch: 'main' })], truncated: false },
      'workspace.readContext': {
        workspaceId: 'w1',
        branch: 'feature',
        displayName: 'fixture',
        terminals: []
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', {
    workspaceId: 'w1',
    branch: 'feature'
  })
  if (!result.ok) assert.fail('本地工作区应扫描成功')
  assert.equal(result.workspace.branch, 'feature')
  await worker.deactivate()
})

test('worker locate 按打开的 package.json 文本定位包', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  const text = await readFile(path.join(workerRoot, 'packages', 'app', 'package.json'), 'utf8')
  const result = await worker.request('packageScripts.locate', {
    workspaceId: 'w1',
    text
  })
  if (!result.ok) assert.fail('应定位到打开的 package.json')
  assert.equal(result.packageDir, path.join(workerRoot, 'packages', 'app'))
  await worker.deactivate()
})

test('worker locate 报告内容相同的多个 package.json', async () => {
  await writeJson(path.join(workerRoot, 'packages', 'copy', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host })
  await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  const text = await readFile(path.join(workerRoot, 'packages', 'app', 'package.json'), 'utf8')
  const result = await worker.request('packageScripts.locate', {
    workspaceId: 'w1',
    text
  })
  if (!result.ok) assert.fail('应定位到打开的 package.json')
  assert.equal(result.matches, 2)
  await worker.deactivate()
})

test('worker scan 返回包并按设置过滤', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false }
    },
    settings: { exclude: 'packages/legacy/**', packageManager: 'pnpm' }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!result.ok) assert.fail('本地工作区应扫描成功')
  assert.equal(result.workspace.id, 'w1')
  assert.deepEqual(
    result.packages.map((pkg) => pkg.relativeDir),
    ['', 'packages/app', 'packages/other']
  )
  assert.deepEqual(
    result.packages.map((pkg) => pkg.packageManager),
    ['pnpm', 'pnpm', 'pnpm']
  )
  await worker.deactivate()
})
