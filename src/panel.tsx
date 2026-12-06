// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
  on,
  plugin,
  read,
  set,
  settings,
  Spinner,
  Text,
  update,
  type PanelContext
} from 'orca'
import {
  normalizeScanSettings,
  SCAN_SETTING_KEYS,
  type PackageInfo,
  type PackageScript,
  type ScanResult
} from './protocol'

type WorkspaceState = { workspaceId?: string; branch: string; displayName: string }
type ScanOk = Extract<ScanResult, { ok: true }>
type ScanCacheEntry = { key: string; result: ScanOk }

/** What the panel knows about the focused workspace; null when none is open. */
const workspace = atom<WorkspaceState | null>(null)
/** The worker's last scan answer, null before the first answer. */
const scan = atom<ScanResult | null>(null)
/**
 * 最近一次成功扫描，按工作区分支缓存；面板关闭再打开时先命中这里，不重复扫描。
 * `plugin` 作用域跨面板运行保留；手动刷新、设置变化、工作区分支变化会强制重扫。
 */
const scanCache = atom<ScanCacheEntry | null>('scanCache', null, {
  persist: 'plugin',
  version: 1
})
const loading = atom(false)
const error = atom<string | null>(null)
const query = atom('')
/** `dir\0script` of the run in flight and the token that identifies it. */
const running = atom<{ key: string; token: number } | null>(null)
/** Per-script failures, keyed the same way as `running.key`. */
const runErrors = atom<Record<string, string>>({})
/** Bumped per scan so a stale answer cannot overwrite a newer one. */
const generation = atom(0)
const INITIAL_VISIBLE = 100
const visiblePackages = atom(INITIAL_VISIBLE)
/** Per-package script limits, by package dir; missing means INITIAL_VISIBLE. */
const visibleScripts = atom<Record<string, number>>({})

const COMMAND_DISPLAY_LIMIT = 300
const PAGE_SIZE = 50
const SEARCH_LIMIT = 200
/** Total script rows rendered at once; keeps the panel under Orca's 5000-node limit. */
const MAX_VISIBLE_SCRIPT_ROWS = 400
const MAX_WARNINGS = 20

/** The focused workspace key; a terminals-only change keeps it the same. */
let lastKey: string | null = null
let panelSignal: AbortSignal | undefined

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function scriptKey(dir: string, name: string): string {
  return dir + '\0' + name
}

function workspaceKey(workspaceId: string, branch: string): string {
  return workspaceId + '\0' + branch
}

function clipText(value: string, limit = COMMAND_DISPLAY_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** Resets the view-only state that belongs to one scan result. */
function resetViewState(): void {
  set(visiblePackages, INITIAL_VISIBLE)
  set(visibleScripts, {})
  set(runErrors, {})
}

/** Clears everything that belongs to the previous workspace's scan. */
function resetScanState(): void {
  set(scan, null)
  set(error, null)
  set(query, '')
  set(running, null)
  resetViewState()
}

function isEmptyScan(result: ScanResult | null): boolean {
  // 有警告时保留正常视图，否则读取失败的 package.json 会被空状态吞掉。
  return result !== null && result.ok && result.packages.length === 0 && result.warnings.length === 0
}

function visibleScriptCount(pkg: PackageInfo, limit: number, maxRows: number): number {
  return Math.min(pkg.scripts.length, limit, maxRows)
}

/** Applies one scan result and resets paging/search-independent view state. */
function applyScan(result: ScanResult): void {
  set(scan, result)
  set(error, null)
  resetViewState()
}

/** The settings that change scan output; folded into the cache key so a change
 * made while the panel was closed still forces a fresh scan on reopen. */
async function settingsSignature(): Promise<string> {
  try {
    const [packageManager, exclude, excludeScripts] = await Promise.all(
      SCAN_SETTING_KEYS.map((key) => settings.get(key))
    )
    return JSON.stringify(normalizeScanSettings({ packageManager, exclude, excludeScripts }))
  } catch {
    return 'unknown'
  }
}

/** Scans the current workspace; only the newest scan may write its answer. A cached answer wins unless forced. */
async function doScan(force = false): Promise<void> {
  const current = read(workspace)
  if (!current?.workspaceId) return
  const workspaceId = current.workspaceId
  const key = workspaceKey(workspaceId, current.branch)
  const run = read(generation) + 1
  set(generation, run)

  if (!force) {
    // 先同步上屏同工作区的缓存，避免打开面板时闪一下“正在扫描”；
    // 再异步确认设置是否变过，变了才强制重扫。
    const cached = read(scanCache)
    const prefix = `${key}\0`
    if (cached?.key.startsWith(prefix)) {
      applyScan(cached.result)
      set(loading, false)
      const signature = await settingsSignature()
      if (read(generation) !== run) return
      if (cached.key !== `${prefix}${signature}`) void doScan(true)
      return
    }
  }

  let cacheKey: string | undefined
  let signature: Promise<string>
  if (force) {
    // 强制扫描不必等设置签名：请求先发，签名只用于结果写入缓存。
    signature = settingsSignature()
  } else {
    cacheKey = `${key}\0${await settingsSignature()}`
    if (read(generation) !== run) return
    const cached = read(scanCache)
    if (cached?.key === cacheKey) {
      applyScan(cached.result)
      set(loading, false)
      return
    }
    signature = Promise.resolve(cacheKey)
  }

  set(loading, true)
  try {
    const [result, resolvedSignature] = await Promise.all([
      plugin.request('packageScripts.scan', { workspaceId }, { signal: panelSignal }),
      signature
    ])
    if (read(generation) !== run) return
    applyScan(result)
    if (result.ok) {
      set(scanCache, { key: cacheKey ?? `${key}\0${resolvedSignature}`, result })
    } else {
      set(scanCache, null)
    }
  } catch (err) {
    if (read(generation) !== run) return
    set(scanCache, null)
    set(error, errorMessage(err))
  } finally {
    if (read(generation) === run) set(loading, false)
  }
}

/** Starts one script in a terminal and records its failure on the row. */
async function runScript(pkg: PackageInfo, scriptName: string): Promise<void> {
  const current = read(workspace)
  if (!current?.workspaceId) return
  const workspaceAtStart = workspaceKey(current.workspaceId, current.branch)
  const token = (read(running)?.token ?? 0) + 1
  const key = scriptKey(pkg.dir, scriptName)
  set(running, { key, token })
  update(runErrors, (errors) => {
    if (!(key in errors)) return errors
    const next = { ...errors }
    delete next[key]
    return next
  })
  const stillHere = (): boolean => {
    const latest = read(workspace)
    return (
      latest?.workspaceId !== undefined &&
      workspaceKey(latest.workspaceId, latest.branch) === workspaceAtStart
    )
  }
  try {
    const result = await plugin.request(
      'packageScripts.run',
      { workspaceId: current.workspaceId, packageDir: pkg.dir, script: scriptName },
      { signal: panelSignal }
    )
    if (!stillHere()) return
    if (!result.ok) update(runErrors, (errors) => ({ ...errors, [key]: result.message }))
  } catch (err) {
    if (!stillHere()) return
    update(runErrors, (errors) => ({ ...errors, [key]: errorMessage(err) }))
  } finally {
    const active = read(running)
    if (active?.key === key && active.token === token) set(running, null)
  }
}

/** Clears everything that belongs to the previous workspace. */
function clearWorkspace(): void {
  lastKey = null
  set(generation, read(generation) + 1)
  set(workspace, null)
  resetScanState()
  set(loading, false)
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  lastKey = null
  panelSignal = ctx.signal
  // 先把上次的扫描结果同步上屏，避免等待 workspace.changed 首帧时闪“正在扫描”。
  const cached = read(scanCache)
  if (cached) {
    const [workspaceId, branch] = cached.key.split('\0')
    if (workspaceId && branch !== undefined) {
      set(workspace, {
        workspaceId,
        branch,
        displayName: cached.result.workspace.name
      })
      applyScan(cached.result)
    }
  }
  ctx.subscriptions.push(
    on('workspace.changed', ({ context }) => {
      if (!context?.workspaceId) {
        clearWorkspace()
        return
      }
      set(workspace, {
        workspaceId: context.workspaceId,
        branch: context.branch,
        displayName: context.displayName
      })
      const key = workspaceKey(context.workspaceId, context.branch)
      if (key === lastKey) return
      lastKey = key
      resetScanState()
      void doScan()
    })
  )
  ctx.subscriptions.push(
    settings.onDidChange((change) => {
      if (!SCAN_SETTING_KEYS.some((key) => key === change.key)) return
      if (read(workspace)?.workspaceId) void doScan(true)
    })
  )
}

function retry(): void {
  if (!read(workspace)?.workspaceId) return
  set(scan, null)
  set(error, null)
  void doScan(true)
}

function Header({ current }: { current: WorkspaceState }) {
  const result = read(scan)
  const busy = read(loading)
  const title = result !== null && result.ok ? result.workspace.name : current.displayName
  const subtitle = result !== null && result.ok ? result.workspace.path : current.branch
  const root =
    result !== null && result.ok
      ? result.packages.find((pkg) => pkg.relativeDir === '')
      : undefined
  return (
    <Box direction="column" gap="sm" width="100%" minWidth={0}>
      <Box direction="row" justify="between" gap="sm" align="center" width="100%" minWidth={0}>
        <Box direction="column" gap="xs" grow minWidth={0}>
          <Text weight="semibold" truncate>
            {title}
          </Text>
          <Text muted size="xs" truncate>
            {subtitle}
          </Text>
        </Box>
        <Box direction="row" gap="xs" align="center" shrink={false}>
          {root ? <Badge>{root.packageManager}</Badge> : null}
          <IconButton
            icon="refresh"
            label="刷新"
            disabled={busy}
            onPress={() => void doScan(true)}
          />
        </Box>
      </Box>
      <Box width="100%" minWidth={0}>
        <Input
          label="搜索脚本"
          type="search"
          placeholder="搜索脚本、命令或包"
          value={read(query)}
          onChange={(value) => set(query, value)}
        />
      </Box>
    </Box>
  )
}

function Content() {
  const failure = read(error)
  const current = read(workspace)
  const result = read(scan)

  if (failure !== null) {
    return (
      <Callout tone="danger">
        <Box direction="column" gap="sm" minWidth={0}>
          <Text>{failure}</Text>
          <Button onPress={retry}>重试</Button>
        </Box>
      </Callout>
    )
  }
  if (current === null) return <EmptyState title="没有打开的工作区" />
  if (result === null) return <Spinner label="正在扫描 package.json" />
  if (!result.ok) {
    if (result.code === 'unsupported_host') {
      return (
        <Callout tone="warning">
          <Text>仅支持本地工作区</Text>
        </Callout>
      )
    }
    return (
      <Callout tone="danger">
        <Box direction="column" gap="sm" minWidth={0}>
          <Text>{result.message}</Text>
          <Button onPress={retry}>重试</Button>
        </Box>
      </Callout>
    )
  }
  if (isEmptyScan(result)) {
    return (
      <Box direction="column" gap="sm" align="start" width="100%" minWidth={0}>
        <EmptyState
          title="没有 npm scripts"
          description="当前工作区没有可运行的 package.json 脚本。"
        />
        <Button variant="ghost" onPress={retry}>
          重新扫描
        </Button>
      </Box>
    )
  }
  return <Packages result={result} />
}

function Packages({ result }: { result: ScanOk }) {
  const text = read(query).trim().toLowerCase()
  const scriptCount = result.packages.reduce((sum, pkg) => sum + pkg.scripts.length, 0)
  const summary = `${result.packages.length} 个包 · ${scriptCount} 个脚本${
    result.truncated ? '（已截断）' : ''
  }`
  const warnings = result.warnings.slice(0, MAX_WARNINGS)
  const hiddenWarnings = result.warnings.length - warnings.length
  return (
    <Box direction="column" gap="sm" width="100%" minWidth={0}>
      {text ? <SearchResults result={result} text={text} /> : <GroupedPackages result={result} />}
      <Text muted size="xs" truncate>
        {summary}
      </Text>
      {warnings.length > 0 ? (
        <Box width="100%" minWidth={0}>
          <Collapsible
            title={`${result.warnings.length} 条警告`}
            description={clipText(`${warnings[0].path}: ${warnings[0].message}`, 160)}
          >
            <Box direction="column" gap="xs" minWidth={0}>
              {warnings.map((warning, index) => (
                <Text key={`${warning.path}-${index}`} muted size="xs" truncate>
                  {clipText(`${warning.path}: ${warning.message}`)}
                </Text>
              ))}
              {hiddenWarnings > 0 ? (
                <Text muted size="xs">
                  {`还有 ${hiddenWarnings} 条警告未显示`}
                </Text>
              ) : null}
            </Box>
          </Collapsible>
        </Box>
      ) : null}
    </Box>
  )
}

function GroupedPackages({ result }: { result: ScanOk }) {
  const limit = read(visiblePackages)
  const limits = read(visibleScripts)
  const candidates = result.packages.slice(0, limit)
  const shown: { pkg: PackageInfo; maxRows: number }[] = []
  let usedRows = 0
  let budgetHit = false
  for (const pkg of candidates) {
    const allowance = MAX_VISIBLE_SCRIPT_ROWS - usedRows
    const rows = visibleScriptCount(pkg, limits[pkg.dir] ?? INITIAL_VISIBLE, allowance)
    if (shown.length > 0 && rows <= 0) {
      budgetHit = true
      break
    }
    shown.push({ pkg, maxRows: allowance })
    usedRows += rows
  }
  const remaining = result.packages.length - shown.length
  return (
    <Box direction="column" gap="sm" width="100%" minWidth={0}>
      {shown.map(({ pkg, maxRows }) => (
        <PackageGroup key={pkg.dir} pkg={pkg} maxRows={maxRows} />
      ))}
      {budgetHit ? (
        <Text muted size="xs">
          {`为保持流畅，已显示 ${shown.length} 个包；还有 ${remaining} 个包，请用搜索查找。`}
        </Text>
      ) : null}
      {remaining > 0 && !budgetHit ? (
        <Button variant="ghost" onPress={() => update(visiblePackages, (n) => n + PAGE_SIZE)}>
          {`显示更多包（还有 ${remaining} 个）`}
        </Button>
      ) : null}
    </Box>
  )
}

function PackageGroup({ pkg, maxRows }: { pkg: PackageInfo; maxRows: number }) {
  const limits = read(visibleScripts)
  const limit = limits[pkg.dir] ?? INITIAL_VISIBLE
  const allowed = visibleScriptCount(pkg, limit, maxRows)
  const shown = pkg.scripts.slice(0, allowed)
  const remaining = pkg.scripts.length - shown.length
  const canExpand = remaining > 0 && limit < maxRows
  return (
    <Box width="100%" minWidth={0}>
      <Collapsible
        title={clipText(pkg.relativeDir || 'package.json', 120)}
        description={clipText(
          `${pkg.name} · ${pkg.scripts.length} 个脚本 · ${pkg.packageManager}`,
          160
        )}
        defaultOpen={pkg.relativeDir === '' || pkg.scripts.length <= 8}
      >
        <Box direction="column" gap="xs" paddingX="md" width="100%" minWidth={0}>
          {shown.map((script) => (
            <ScriptRow key={script.name} pkg={pkg} script={script} />
          ))}
          {canExpand ? (
            <Button
              variant="ghost"
              onPress={() =>
                update(visibleScripts, (limitsNow) => ({
                  ...limitsNow,
                  [pkg.dir]: limit + PAGE_SIZE
                }))
              }
            >
              {`显示更多脚本（还有 ${remaining} 个）`}
            </Button>
          ) : remaining > 0 ? (
            <Text muted size="xs">
              已达到显示上限，请用搜索查找。
            </Text>
          ) : null}
        </Box>
      </Collapsible>
    </Box>
  )
}

function SearchResults({ result, text }: { result: ScanOk; text: string }) {
  const hits: { pkg: PackageInfo; script: PackageScript }[] = []
  for (const pkg of result.packages) {
    const name = pkg.name.toLowerCase()
    const dir = pkg.relativeDir.toLowerCase()
    for (const script of pkg.scripts) {
      if (
        script.name.toLowerCase().includes(text) ||
        script.command.toLowerCase().includes(text) ||
        name.includes(text) ||
        dir.includes(text)
      ) {
        hits.push({ pkg, script })
      }
    }
  }
  const shown = hits.slice(0, SEARCH_LIMIT)
  const remaining = hits.length - shown.length
  return (
    <Box direction="column" gap="xs" paddingX="sm" width="100%" minWidth={0}>
      {shown.map(({ pkg, script }) => (
        <ScriptRow key={scriptKey(pkg.dir, script.name)} pkg={pkg} script={script} showPath />
      ))}
      {remaining > 0 ? (
        <Text muted size="xs">
          {`还有 ${remaining} 条，继续输入缩小范围`}
        </Text>
      ) : null}
    </Box>
  )
}

function ScriptRow({
  pkg,
  script,
  showPath
}: {
  pkg: PackageInfo
  script: PackageScript
  showPath?: boolean
}) {
  const key = scriptKey(pkg.dir, script.name)
  const isRunning = read(running)?.key === key
  const failure = read(runErrors)[key]
  const command = clipText(script.command)
  return (
    <Box direction="column" gap="xs" width="100%" minWidth={0}>
      <Box
        direction="row"
        justify="between"
        gap="sm"
        align="center"
        width="100%"
        minWidth={0}
      >
        <Box direction="column" gap="xs" grow minWidth={0}>
          {showPath ? (
            <Text muted size="xs" truncate>
              {pkg.relativeDir || 'package.json'}
            </Text>
          ) : null}
          <Text weight="medium" truncate>
            {script.name}
          </Text>
          <Text muted size="xs" truncate>
            {command}
          </Text>
        </Box>
        <Box shrink={false}>
          <IconButton
            icon="play"
            label={`运行 ${script.name}`}
            tooltip={command}
            disabled={isRunning}
            onPress={() => void runScript(pkg, script.name)}
          />
        </Box>
      </Box>
      {failure ? (
        <Text tone="danger" size="xs" truncate>
          {clipText(failure)}
        </Text>
      ) : null}
    </Box>
  )
}

export default function Panel() {
  const current = read(workspace)
  const empty = isEmptyScan(read(scan))
  return (
    <Box direction="column" gap="md" width="100%" minWidth={0}>
      {current && !empty ? <Header current={current} /> : null}
      <Content />
    </Box>
  )
}
