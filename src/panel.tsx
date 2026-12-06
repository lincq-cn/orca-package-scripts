// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  on,
  plugin,
  read,
  Row,
  set,
  settings,
  Spinner,
  Stack,
  Text,
  update,
  type PanelContext
} from 'orca'
import type { PackageInfo, ScanResult } from './protocol'

type WorkspaceState = { workspaceId?: string; branch: string; displayName: string }
type ScriptRef = { name: string; command: string }
type ScanOk = Extract<ScanResult, { ok: true }>

/** What the panel knows about the focused workspace; null when none is open. */
const workspace = atom<WorkspaceState | null>(null)
/** The worker's last scan answer, null before the first answer. */
const scan = atom<ScanResult | null>(null)
const loading = atom(false)
const error = atom<string | null>(null)
const query = atom('')
/** `dir\0script` of the run in flight, if any. */
const runningKey = atom<string | null>(null)
/** Per-script failures, keyed the same way as `runningKey`. */
const runErrors = atom<Record<string, string>>({})
/** Bumped per scan so a stale answer cannot overwrite a newer one. */
const generation = atom(0)
const visiblePackages = atom(100)
/** Per-package script limits, by package dir; missing means 100. */
const visibleScripts = atom<Record<string, number>>({})

const COMMAND_DISPLAY_LIMIT = 300
const PAGE_SIZE = 50
const SEARCH_LIMIT = 200

/** The focused workspace key; a terminals-only change keeps it the same. */
let lastKey: string | null = null
let panelSignal: AbortSignal | undefined

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function scriptKey(dir: string, name: string): string {
  return dir + '\0' + name
}

function displayCommand(command: string): string {
  return command.length > COMMAND_DISPLAY_LIMIT
    ? `${command.slice(0, COMMAND_DISPLAY_LIMIT)}…`
    : command
}

/** Scans one workspace; only the newest scan may write its answer. */
async function doScan(workspaceId: string): Promise<void> {
  const run = read(generation) + 1
  set(generation, run)
  set(loading, true)
  try {
    const result = await plugin.request(
      'packageScripts.scan',
      { workspaceId },
      { signal: panelSignal }
    )
    if (read(generation) !== run) return
    set(scan, result)
    set(error, null)
    set(visiblePackages, 100)
    set(visibleScripts, {})
    set(runErrors, {})
  } catch (err) {
    if (read(generation) !== run) return
    set(error, errorMessage(err))
  } finally {
    if (read(generation) === run) set(loading, false)
  }
}

/** Starts one script in a terminal and records its failure on the row. */
async function runScript(pkg: PackageInfo, scriptName: string): Promise<void> {
  const current = read(workspace)
  if (!current?.workspaceId) return
  const key = scriptKey(pkg.dir, scriptName)
  set(runningKey, key)
  update(runErrors, (errors) => {
    if (!(key in errors)) return errors
    const next = { ...errors }
    delete next[key]
    return next
  })
  try {
    const result = await plugin.request(
      'packageScripts.run',
      { workspaceId: current.workspaceId, packageDir: pkg.dir, script: scriptName },
      { signal: panelSignal }
    )
    if (!result.ok) update(runErrors, (errors) => ({ ...errors, [key]: result.message }))
  } catch (err) {
    update(runErrors, (errors) => ({ ...errors, [key]: errorMessage(err) }))
  } finally {
    if (read(runningKey) === key) set(runningKey, null)
  }
}

/** Clears everything that belongs to the previous workspace. */
function clearWorkspace(): void {
  lastKey = null
  set(generation, read(generation) + 1)
  set(workspace, null)
  set(scan, null)
  set(error, null)
  set(runErrors, {})
  set(loading, false)
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  lastKey = null
  panelSignal = ctx.signal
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
      const key = context.workspaceId + '\0' + context.branch
      if (key === lastKey) return
      lastKey = key
      set(scan, null)
      set(error, null)
      set(runErrors, {})
      void doScan(context.workspaceId)
    })
  )
  ctx.subscriptions.push(
    settings.onDidChange((change) => {
      if (
        change.key !== 'packageManager' &&
        change.key !== 'exclude' &&
        change.key !== 'excludeScripts'
      ) {
        return
      }
      const current = read(workspace)
      if (current?.workspaceId) void doScan(current.workspaceId)
    })
  )
}

function retry(): void {
  const current = read(workspace)
  if (!current?.workspaceId) return
  set(scan, null)
  set(error, null)
  set(runErrors, {})
  void doScan(current.workspaceId)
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
    <Stack gap="sm">
      <Row justify="between" gap="sm" align="center">
        <Stack gap="xs">
          <Heading>{title}</Heading>
          <Text muted size="xs">
            {subtitle}
          </Text>
        </Stack>
        <Row gap="xs" align="center">
          {root ? <Badge>{root.packageManager}</Badge> : null}
          <IconButton
            icon="refresh"
            label="刷新"
            disabled={busy}
            onPress={() => {
              const latest = read(workspace)
              if (latest?.workspaceId) void doScan(latest.workspaceId)
            }}
          />
        </Row>
      </Row>
      <Input
        label="搜索脚本"
        type="search"
        placeholder="搜索脚本、命令或包"
        value={read(query)}
        onChange={(value) => set(query, value)}
      />
    </Stack>
  )
}

function Content() {
  const failure = read(error)
  const current = read(workspace)
  const result = read(scan)

  if (failure !== null) {
    return (
      <Callout tone="danger">
        <Stack gap="sm">
          <Text>{failure}</Text>
          <Button onPress={retry}>重试</Button>
        </Stack>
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
        <Stack gap="sm">
          <Text>{result.message}</Text>
          <Button onPress={retry}>重试</Button>
        </Stack>
      </Callout>
    )
  }
  if (result.packages.length === 0) return <EmptyState title="没有找到 package.json" />
  return <Packages result={result} />
}

function Packages({ result }: { result: ScanOk }) {
  const text = read(query).trim().toLowerCase()
  const scriptCount = result.packages.reduce((sum, pkg) => sum + pkg.scripts.length, 0)
  const summary = `${result.packages.length} 个包 · ${scriptCount} 个脚本${
    result.truncated ? '（已截断）' : ''
  }`
  return (
    <Stack gap="sm">
      {text ? <SearchResults result={result} text={text} /> : <GroupedPackages result={result} />}
      <Text muted size="xs">
        {summary}
      </Text>
      {result.warnings.length > 0 ? (
        <Collapsible
          title={`${result.warnings.length} 条警告`}
          description={result.warnings[0].message}
        >
          <Stack gap="xs">
            {result.warnings.map((warning, index) => (
              <Text key={`${warning.path}-${index}`} muted size="xs">
                {`${warning.path}: ${warning.message}`}
              </Text>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function GroupedPackages({ result }: { result: ScanOk }) {
  const limit = read(visiblePackages)
  const shown = result.packages.slice(0, limit)
  const remaining = result.packages.length - shown.length
  return (
    <Stack gap="sm">
      {shown.map((pkg) => (
        <PackageGroup key={pkg.dir} pkg={pkg} />
      ))}
      {remaining > 0 ? (
        <Button variant="ghost" onPress={() => update(visiblePackages, (n) => n + PAGE_SIZE)}>
          {`显示更多包（还有 ${remaining} 个）`}
        </Button>
      ) : null}
    </Stack>
  )
}

function PackageGroup({ pkg }: { pkg: PackageInfo }) {
  const limits = read(visibleScripts)
  const limit = limits[pkg.dir] ?? 100
  const shown = pkg.scripts.slice(0, limit)
  const remaining = pkg.scripts.length - shown.length
  return (
    <Collapsible
      title={pkg.relativeDir || 'package.json'}
      description={`${pkg.name} · ${pkg.scripts.length} 个脚本 · ${pkg.packageManager}`}
      defaultOpen={pkg.relativeDir === '' || pkg.scripts.length <= 8}
    >
      <Stack gap="xs">
        {shown.map((script) => (
          <ScriptRow key={script.name} pkg={pkg} script={script} />
        ))}
        {remaining > 0 ? (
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
        ) : null}
      </Stack>
    </Collapsible>
  )
}

function SearchResults({ result, text }: { result: ScanOk; text: string }) {
  const hits: { pkg: PackageInfo; script: ScriptRef }[] = []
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
    <Stack gap="xs">
      {shown.map(({ pkg, script }) => (
        <ScriptRow key={`${pkg.dir}\0${script.name}`} pkg={pkg} script={script} showPath />
      ))}
      {remaining > 0 ? (
        <Text muted size="xs">
          {`还有 ${remaining} 条，继续输入缩小范围`}
        </Text>
      ) : null}
    </Stack>
  )
}

function ScriptRow({
  pkg,
  script,
  showPath
}: {
  pkg: PackageInfo
  script: ScriptRef
  showPath?: boolean
}) {
  const key = scriptKey(pkg.dir, script.name)
  const running = read(runningKey) === key
  const failure = read(runErrors)[key]
  return (
    <Stack gap="xs">
      <Row justify="between" gap="sm" align="center">
        <Stack gap="xs">
          {showPath ? (
            <Text muted size="xs">
              {pkg.relativeDir || 'package.json'}
            </Text>
          ) : null}
          <Text weight="medium">{script.name}</Text>
          <Text muted size="xs" truncate>
            {displayCommand(script.command)}
          </Text>
        </Stack>
        <IconButton
          icon="play"
          label={`运行 ${script.name}`}
          tooltip={script.command}
          disabled={running}
          onPress={() => void runScript(pkg, script.name)}
        />
      </Row>
      {failure ? (
        <Text tone="danger" size="xs">
          {failure}
        </Text>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const current = read(workspace)
  return (
    <Stack gap="md">
      {current ? <Header current={current} /> : null}
      <Content />
    </Stack>
  )
}
