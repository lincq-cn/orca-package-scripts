// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { RunResult, ScanResult } from './protocol'

type ScanOk = Extract<ScanResult, { ok: true }>

const workspace = { id: 'w1', name: 'demo', path: '/tmp/demo', hostId: null }

function okScan(overrides: Partial<ScanOk> = {}): ScanResult {
  return {
    ok: true,
    workspace,
    packages: [
      {
        dir: '/tmp/demo',
        relativeDir: '',
        name: 'demo',
        packageManager: 'npm',
        scripts: [{ name: 'build', command: 'tsc -p .' }]
      },
      {
        dir: '/tmp/demo/packages/app',
        relativeDir: 'packages/app',
        name: 'app',
        packageManager: 'pnpm',
        scripts: [{ name: 'dev', command: 'vite' }]
      }
    ],
    truncated: false,
    elapsedMs: 5,
    warnings: [],
    ...overrides
  }
}

const context = {
  workspaceId: 'w1',
  branch: 'main',
  displayName: 'demo',
  terminals: [] as { id: string; title?: string }[]
}

test('没有工作区时显示空状态', async () => {
  const view = await mount(panel, { host: mockHost() })
  await view.emit('workspace.changed', { context: null })
  assert.equal(view.find({ text: '没有打开的工作区' }) !== null, true)
  await view.unmount()
})

test('远程工作区显示警告', async () => {
  const host = mockHost({
    requests: {
      'packageScripts.scan': (): ScanResult => ({
        ok: false,
        code: 'unsupported_host',
        message: '仅支持本地工作区'
      })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', {
    context: { workspaceId: 'w1', branch: 'main', displayName: 'remote', terminals: [] }
  })
  assert.equal(view.find({ text: '仅支持本地工作区' }) !== null, true)
  await view.unmount()
})

test('加载后按包分组显示脚本，点击运行发送正确参数', async () => {
  let runInput: unknown = null
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => okScan(),
      'packageScripts.run': (input): RunResult => {
        runInput = input
        return { ok: true, terminalId: 't1', title: 'demo', command: 'npm run build' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })

  assert.equal(view.find({ text: /package\.json/ }) !== null, true)
  assert.equal(view.find({ text: 'build' }) !== null, true)
  assert.equal(view.find({ label: '运行 build' }) !== null, true)

  await view.press({ label: '运行 build' })
  assert.deepEqual(runInput, { workspaceId: 'w1', packageDir: '/tmp/demo', script: 'build' })
  await view.unmount()
})

test('运行失败时在行下显示错误', async () => {
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => okScan(),
      'packageScripts.run': (): RunResult => ({ ok: false, code: 'run_failed', message: 'boom' })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })
  await view.press({ label: '运行 build' })
  assert.equal(view.find({ text: 'boom' }) !== null, true)
  await view.unmount()
})

test('搜索跨包过滤脚本名、命令与包路径', async () => {
  const host = mockHost({ requests: { 'packageScripts.scan': () => okScan() } })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })

  await view.type({ label: '搜索脚本' }, 'vite')
  assert.equal(view.find({ text: 'dev' }) !== null, true)
  assert.equal(view.find({ text: 'build' }) === null, true)
  await view.unmount()
})

test('只有 terminals 变化时不重扫，branch 变化时重扫', async () => {
  let scans = 0
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => {
        scans += 1
        return okScan()
      }
    }
  })
  const view = await mount(panel, { host })

  await view.emit('workspace.changed', { context })
  assert.equal(scans, 1)

  await view.emit('workspace.changed', {
    context: { ...context, terminals: [{ id: 't2' }] }
  })
  assert.equal(scans, 1)

  await view.emit('workspace.changed', { context: { ...context, branch: 'dev' } })
  assert.equal(scans, 2)
  await view.unmount()
})

test('刷新按钮触发重新扫描', async () => {
  let scans = 0
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => {
        scans += 1
        return okScan()
      }
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })
  assert.equal(scans, 1)

  await view.press({ label: '刷新' })
  assert.equal(scans, 2)
  await view.unmount()
})

test('截断结果显示（已截断）', async () => {
  const host = mockHost({
    requests: { 'packageScripts.scan': () => okScan({ truncated: true }) }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })
  assert.equal(view.find({ text: /已截断/ }) !== null, true)
  await view.unmount()
})

test('没有 npm scripts 时不渲染任何插件内容', async () => {
  const host = mockHost({
    requests: { 'packageScripts.scan': () => okScan({ packages: [] }) }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', {
    context: { ...context, workspaceId: 'w-empty' }
  })
  assert.equal(view.find({ type: 'EmptyState' }), null)
  assert.equal(view.find({ label: '搜索脚本' }), null)
  assert.equal(view.find({ text: /没有 npm scripts/ }), null)
  await view.unmount()
})

test('没有脚本但有警告时显示警告，而不是空状态', async () => {
  const host = mockHost({
    requests: {
      'packageScripts.scan': () =>
        okScan({
          packages: [],
          warnings: [{ path: '/tmp/demo/package.json', message: 'package.json 解析失败' }]
        })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', {
    context: { ...context, workspaceId: 'w-warning' }
  })
  assert.equal(view.find({ text: /解析失败/ }) !== null, true)
  assert.equal(view.find({ type: 'Input' }) !== null, true)
  assert.equal(view.find({ type: 'EmptyState' }), null)
  await view.unmount()
})

test('同一工作区重新打开时命中缓存，不重复扫描', async () => {
  let scans = 0
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => {
        scans += 1
        return okScan()
      }
    }
  })
  const cachedContext = { ...context, workspaceId: 'w-cache' }
  const first = await mount(panel, { host })
  await first.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 1)
  await first.settled()
  const persisted = { plugin: first.persisted.plugin }
  await first.unmount()

  const second = await mount(panel, { host, persisted })
  await second.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 1)
  assert.equal(second.find({ text: 'build' }) !== null, true)
  await second.unmount()
})

test('截断的空结果仍显示已截断，而不是空内容', async () => {
  const host = mockHost({
    requests: {
      'packageScripts.scan': () => okScan({ packages: [], truncated: true })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context })
  assert.equal(view.find({ text: /已截断/ }) !== null, true)
  await view.unmount()
})

test('缓存里的空扫描不会阻止重新扫描', async () => {
  let scans = 0
  const request = (): ScanResult => {
    scans += 1
    return scans === 1 ? okScan({ packages: [] }) : okScan()
  }
  const host = mockHost({ requests: { 'packageScripts.scan': request } })
  const cachedContext = { ...context, workspaceId: 'w-empty-cache' }
  const first = await mount(panel, { host })
  await first.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 1)
  await first.settled()
  const persisted = { plugin: first.persisted.plugin }
  await first.unmount()

  const second = await mount(panel, { host, persisted })
  await second.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 2)
  assert.equal(second.find({ text: 'build' }) !== null, true)
  await second.unmount()
})

test('面板关闭后修改设置，重新打开时不会误用旧缓存', async () => {
  let scans = 0
  const request = (): ScanResult => {
    scans += 1
    return okScan()
  }
  const cachedContext = { ...context, workspaceId: 'w-settings-cache' }
  const firstHost = mockHost({
    settings: { packageManager: 'npm' },
    requests: { 'packageScripts.scan': request }
  })
  const first = await mount(panel, { host: firstHost })
  await first.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 1)
  await first.settled()
  const persisted = { plugin: first.persisted.plugin }
  await first.unmount()

  const secondHost = mockHost({
    settings: { packageManager: 'pnpm' },
    requests: { 'packageScripts.scan': request }
  })
  const second = await mount(panel, { host: secondHost, persisted })
  await second.emit('workspace.changed', { context: cachedContext })
  assert.equal(scans, 2)
  await second.unmount()
})

test('包太多时按行数预算截断，避免超过面板节点上限', async () => {
  const packages = Array.from({ length: 5 }, (_, pkgIndex) => ({
    dir: `/tmp/demo/p${pkgIndex}`,
    relativeDir: `p${pkgIndex}`,
    name: `pkg${pkgIndex}`,
    packageManager: 'npm' as const,
    scripts: Array.from({ length: 100 }, (_, scriptIndex) => ({
      name: `s${scriptIndex}`,
      command: `echo ${scriptIndex}`
    }))
  }))
  const host = mockHost({
    requests: { 'packageScripts.scan': () => okScan({ packages }) }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context: { ...context, workspaceId: 'w-budget' } })
  assert.equal(view.find({ text: /为保持流畅/ }) !== null, true)
  assert.equal(view.find({ text: /pkg4/ }), null)
  await view.unmount()
})

test('单个包展开也不会超过全局行预算', async () => {
  const pkg = {
    dir: '/tmp/demo/big',
    relativeDir: '',
    name: 'big',
    packageManager: 'npm' as const,
    scripts: Array.from({ length: 1000 }, (_, index) => ({
      name: `s${index}`,
      command: `echo ${index}`
    }))
  }
  const host = mockHost({
    requests: { 'packageScripts.scan': () => okScan({ packages: [pkg] }) }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context: { ...context, workspaceId: 'w-big' } })
  for (let i = 0; i < 6; i += 1) {
    await view.press({ text: /显示更多脚本/ })
  }
  assert.equal(view.find({ text: '已达到显示上限，请用搜索查找。' }) !== null, true)
  await view.unmount()
})
