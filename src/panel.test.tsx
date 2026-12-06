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
