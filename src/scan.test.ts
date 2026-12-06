import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, assert, test } from 'orca/testing'
import {
  buildRunCommand,
  buildRunTitle,
  globToRegExp,
  parsePackageManagerField,
  resolvePackageManager,
  shellQuote,
  validatePackageDir
} from './scan'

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

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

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
