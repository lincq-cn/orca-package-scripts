import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const tempDirs: string[] = []
let root: string

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(value))
}

function localWorkspace() {
  return {
    id: 'w1',
    kind: 'folder' as const,
    name: 'fixture',
    path: root,
    branch: 'main' as string | null,
    hostId: 'local' as string | null
  }
}

function createHost(settings: Record<string, string> = {}) {
  return mockHost({
    results: {
      'workspace.list': { workspaces: [localWorkspace()], truncated: false },
      'terminal.create': { terminalId: 'term-1' },
      'terminal.focus': { focused: true }
    },
    settings
  })
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'orca-pkg-scripts-'))
  tempDirs.push(root)
  await writeJson(path.join(root, 'package.json'), {
    name: 'root',
    scripts: { build: 'tsc -p .' }
  })
  await writeJson(path.join(root, 'packages', 'app', 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' }
  })
  await writeJson(path.join(root, 'packages', 'legacy', 'package.json'), {
    name: 'legacy',
    scripts: { legacy: 'node legacy.js' }
  })
  await writeJson(path.join(root, 'packages', 'other', 'package.json'), {
    name: 'other',
    scripts: { other: 'node other.js' }
  })
})

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

test('run 构造 cd + 包管理器 + 脚本命令并返回 terminalId', async () => {
  const host = createHost()
  const worker = await mountWorker(main, { host })
  const packageDir = path.join(root, 'packages', 'app')
  const command = `cd '${packageDir}' && npm run 'dev'`

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir,
    script: 'dev'
  })

  assert.deepEqual(result, {
    ok: true,
    terminalId: 'term-1',
    title: 'dev - packages/app',
    command
  })
  assert.deepEqual(host.callsOf('terminal.create').at(-1), {
    workspaceId: 'w1',
    title: 'dev - packages/app',
    command
  })
  assert.deepEqual(host.callsOf('terminal.focus').at(-1), { terminalId: 'term-1' })
  await worker.deactivate()
})

test('run 根包也前置 cd', async () => {
  const host = createHost()
  const worker = await mountWorker(main, { host })

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: root,
    script: 'build'
  })

  if (!result.ok) assert.fail('根包脚本应能运行')
  assert.equal(result.title, 'build')
  assert.equal(result.command, `cd '${root}' && npm run 'build'`)
  await worker.deactivate()
})

test('run 未知脚本返回 script_not_found', async () => {
  const host = createHost()
  const worker = await mountWorker(main, { host })

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, 'packages', 'app'),
    script: 'missing'
  })

  assert.deepEqual(result, {
    ok: false,
    code: 'script_not_found',
    message: 'Script not found: missing'
  })
  await worker.deactivate()
})

test('run 拒绝路径穿越与 node_modules', async () => {
  const host = createHost()
  const worker = await mountWorker(main, { host })

  const outside = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, '..'),
    script: 'build'
  })
  if (outside.ok) assert.fail('越界目录应被拒绝')
  assert.equal(outside.code, 'package_not_found')

  const inNodeModules = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, 'node_modules', 'x'),
    script: 'build'
  })
  if (inNodeModules.ok) assert.fail('node_modules 目录应被拒绝')
  assert.equal(inNodeModules.code, 'package_not_found')

  await worker.deactivate()
})

test('run 拒绝指向工作区外的目录符号链接', async () => {
  const outside = await mkdtemp(path.join(tmpdir(), 'orca-pkg-outside-'))
  tempDirs.push(outside)
  await writeJson(path.join(outside, 'package.json'), {
    name: 'outside',
    scripts: { escaped: 'node escaped.js' }
  })
  await symlink(outside, path.join(root, 'linked'), 'dir')

  const host = createHost()
  const worker = await mountWorker(main, { host })
  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, 'linked'),
    script: 'escaped'
  })

  if (result.ok) assert.fail('工作区外的符号链接应被拒绝')
  assert.equal(result.code, 'package_not_found')
  await worker.deactivate()
})

test('run 不要求包出现在扫描结果里', async () => {
  const host = createHost({ exclude: 'packages/other/**' })
  const worker = await mountWorker(main, { host })

  const scan = await worker.request('packageScripts.scan', { workspaceId: 'w1' })
  if (!scan.ok) assert.fail('扫描应成功')
  assert.deepEqual(
    scan.packages.map((pkg) => pkg.relativeDir),
    ['', 'packages/app', 'packages/legacy']
  )

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, 'packages', 'other'),
    script: 'other'
  })
  if (!result.ok) assert.fail('未被扫描的包也应能直接运行')
  assert.equal(result.title, 'other - packages/other')
  await worker.deactivate()
})

test('run 对含空格/单引号的路径和脚本名正确转义', async () => {
  const packageDir = path.join(root, 'packages', "it's here")
  await writeJson(path.join(packageDir, 'package.json'), {
    name: 'tricky',
    scripts: { "say 'hi'": 'echo hi' }
  })

  const host = createHost()
  const worker = await mountWorker(main, { host })

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir,
    script: "say 'hi'"
  })

  if (!result.ok) assert.fail('含引号的目录与脚本应能运行')
  assert.equal(
    result.command,
    `cd '${root}/packages/it'\\''s here' && npm run 'say '\\''hi'\\'''`
  )
  assert.equal(result.title, "say 'hi' - packages/it's here")
  await worker.deactivate()
})

test('run 拒绝 __proto__ 这类原型链名字', async () => {
  const host = createHost()
  const worker = await mountWorker(main, { host })

  const result = await worker.request('packageScripts.run', {
    workspaceId: 'w1',
    packageDir: path.join(root, 'packages', 'app'),
    script: '__proto__'
  })

  assert.deepEqual(result, {
    ok: false,
    code: 'script_not_found',
    message: 'Script not found: __proto__'
  })
  await worker.deactivate()
})
