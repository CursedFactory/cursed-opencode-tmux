import { tool, type Plugin, type ToolContext } from '@opencode-ai/plugin'
import type { Event } from '@opencode-ai/sdk'
import { execFile } from 'node:child_process'

const TMUX_SOCKET = 'cursed-opencode'
const MANAGED_OPTION = '@cursed_managed'
const OWNER_OPTION = '@cursed_owner_session'
const POLL_INTERVAL_MS = 1000
const DEFAULT_READ_LIMIT = 500
const FIELD_SEPARATOR = '|'

const CALIFORNIA_CITIES = [
  'adelanto',
  'agoura_hills',
  'albany',
  'alhambra',
  'aliso_viejo',
  'alturas',
  'amador_city',
  'american_canyon',
  'anaheim',
  'anderson',
  'angels_camp',
  'antioch',
  'apple_valley',
  'arcadia',
  'arcata',
  'arroyo_grande',
  'artesia',
  'arvin',
  'atascadero',
  'atherton',
  'atwater',
  'auburn',
  'avalon',
  'avenal',
  'azusa',
  'bakersfield',
  'baldwin_park',
  'banning',
  'barstow',
  'beaumont',
  'bell',
  'bell_gardens',
  'bellflower',
  'belmont',
  'belvedere',
  'benicia',
  'berkeley',
  'beverly_hills',
  'big_bear_lake',
  'biggs',
  'bishop',
  'blue_lake',
  'blythe',
  'bradbury',
  'brawley',
  'brea',
  'brentwood',
  'brisbane',
  'buellton',
  'buena_park',
  'burbank',
  'burlingame',
  'calabasas',
  'calexico',
  'california_city',
  'calimesa',
  'calipatria',
  'calistoga',
  'camarillo',
  'campbell',
  'canyon_lake',
  'capitola',
  'carlsbad',
  'carmel_by_the_sea',
  'carpinteria',
  'carson',
  'cathedral_city',
  'ceres',
  'cerritos',
  'chico',
  'chino',
  'chino_hills',
  'chowchilla',
  'chula_vista',
  'citrus_heights',
  'claremont',
  'clayton',
  'clearlake',
  'cloverdale',
  'clovis',
  'coachella',
  'coalinga',
  'colfax',
  'colma',
  'colton',
  'commerce',
  'compton',
  'concord',
  'corcoran',
  'corning',
  'corona',
  'coronado',
  'corte_madera',
  'costa_mesa',
  'cotati',
  'covina',
  'crescent_city',
  'cudahy',
  'culver_city',
  'cupertino',
  'cypress',
  'daly_city',
  'dana_point',
  'danville',
  'davis',
  'del_mar',
  'del_rey_oaks',
  'delano',
  'desert_hot_springs',
  'diamond_bar',
  'dinuba',
  'dixon',
  'dorris',
  'dos_palos',
  'downey',
  'duarte',
  'dublin',
  'dunsmuir',
  'east_palo_alto',
  'eastvale',
  'el_cajon',
  'el_centro',
  'el_cerrito',
  'el_monte',
  'el_segundo',
  'elk_grove',
  'emeryville',
  'encinitas',
] as const

type TaskStatus = 'running' | 'exited' | 'killed'

type SessionState = {
  opencodeSessionID: string
  tmuxSessionName: string
  city: string
  nextTaskNumber: number
  tasks: Map<string, TaskRecord>
}

type TaskRecord = {
  id: string
  opencodeSessionID: string
  tmuxSessionName: string
  city: string
  windowID: string
  windowName: string
  paneID: string
  title: string
  command: string
  args: string[]
  workdir: string
  notifyOnExit: boolean
  agent?: string
  createdAt: string
  updatedAt: string
  exitedAt?: string
  status: TaskStatus
  exitCode?: number
  exitSignal?: number
  notified: boolean
}

type PaneSnapshot = {
  sessionName: string
  windowID: string
  windowName: string
  paneID: string
  paneDead: boolean
  paneDeadStatus?: number
  paneDeadSignal?: number
}

type TmuxRunResult = {
  stdout: string
  stderr: string
  exitCode: number
}

class TmuxError extends Error {
  code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.code = code
    this.name = 'TmuxError'
  }
}

class TmuxManager {
  private sessions = new Map<string, SessionState>()
  private notifier: ReturnType<typeof setInterval>
  private notifyInFlight = false

  constructor(private readonly pluginInput: Parameters<Plugin>[0]) {
    this.notifier = setInterval(() => {
      void this.pollForExitedTasks()
    }, POLL_INTERVAL_MS)
    this.notifier.unref?.()
  }

  async spawn(args: {
    command: string
    commandArgs: string[]
    workdir: string
    env?: Record<string, string>
    title: string
    notifyOnExit: boolean
    context: ToolContext
  }): Promise<TaskRecord> {
    const session = await this.getOrCreateSession(args.context.sessionID, args.workdir, {
      command: args.command,
      commandArgs: args.commandArgs,
      env: args.env,
      title: args.title,
    })

    const now = new Date().toISOString()
    const taskID = `${session.tmuxSessionName}_${session.nextTaskNumber}`
    session.nextTaskNumber += 1

    let createdWindowID = ''
    let createdWindowName = ''
    let createdPaneID = ''

    if (session.tasks.size === 0) {
      const firstWindow = await this.runTmux(
        [
          'list-windows',
          '-t',
          session.tmuxSessionName,
          '-F',
          `#{window_id}${FIELD_SEPARATOR}#{window_name}${FIELD_SEPARATOR}#{pane_id}`,
        ],
        { check: true },
      )
      const [windowID = '', windowName = '', paneID = ''] = splitFields(firstWindow.stdout)
      createdWindowID = windowID
      createdWindowName = windowName
      createdPaneID = paneID
    } else {
      const created = await this.runTmux([
        'new-window',
        '-d',
        '-t',
        session.tmuxSessionName,
        '-n',
        this.toWindowName(args.title),
        '-c',
        args.workdir,
        '-P',
        '-F',
        `#{window_id}${FIELD_SEPARATOR}#{window_name}${FIELD_SEPARATOR}#{pane_id}`,
        buildShellCommand(args.command, args.commandArgs, args.env),
      ])
      const [windowID = '', windowName = '', paneID = ''] = splitFields(created.stdout)
      createdWindowID = windowID
      createdWindowName = windowName
      createdPaneID = paneID
    }

    await this.markManagedWindowAndPane(session.tmuxSessionName, createdWindowID, createdPaneID)

    const task: TaskRecord = {
      id: taskID,
      opencodeSessionID: args.context.sessionID,
      tmuxSessionName: session.tmuxSessionName,
      city: session.city,
      windowID: createdWindowID,
      windowName: createdWindowName,
      paneID: createdPaneID,
      title: args.title,
      command: args.command,
      args: args.commandArgs,
      workdir: args.workdir,
      notifyOnExit: args.notifyOnExit,
      agent: args.context.agent,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      notified: false,
    }

    session.tasks.set(task.id, task)
    return task
  }

  async list(sessionID: string): Promise<TaskRecord[]> {
    await this.refreshTaskStates()
    const session = this.sessions.get(sessionID)
    if (!session) {
      return []
    }
    return Array.from(session.tasks.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async read(args: {
    sessionID: string
    taskID: string
    offset: number
    limit: number
    pattern?: string
    ignoreCase?: boolean
  }) {
    const task = await this.getOwnedTaskOrThrow(args.sessionID, args.taskID)
    await this.assertManagedOwnership(task)

    const captured = await this.capturePane(task.paneID)
    const rows = captured === '' ? [] : captured.split(/\r?\n/)
    const indexedRows = rows.map((text, lineNumber) => ({ lineNumber, text }))

    let filtered = indexedRows
    if (args.pattern) {
      const regex = new RegExp(args.pattern, args.ignoreCase ? 'i' : undefined)
      filtered = indexedRows.filter((line) => regex.test(line.text))
    }

    const start = Math.max(0, args.offset)
    const end = Math.min(filtered.length, start + Math.max(0, args.limit))
    const slice = filtered.slice(start, end)

    return {
      taskID: task.id,
      paneID: task.paneID,
      status: task.status,
      totalLines: rows.length,
      matchedLines: filtered.length,
      returnedLines: slice.length,
      offset: start,
      hasMore: end < filtered.length,
      lines: slice,
    }
  }

  async write(args: { sessionID: string; taskID: string; data: string }) {
    const task = await this.getOwnedTaskOrThrow(args.sessionID, args.taskID)
    await this.assertManagedOwnership(task)

    const decoded = decodeEscapes(args.data)
    const segments = splitSendSegments(decoded)

    for (const segment of segments) {
      if (segment.type === 'literal') {
        await this.runTmux(['send-keys', '-t', task.paneID, '-l', segment.value])
        continue
      }
      await this.runTmux(['send-keys', '-t', task.paneID, segment.value])
    }

    task.updatedAt = new Date().toISOString()
    return {
      taskID: task.id,
      paneID: task.paneID,
      bytesAccepted: decoded.length,
      segmentsSent: segments.length,
    }
  }

  async kill(args: { sessionID: string; taskID: string; cleanup: boolean }) {
    const task = await this.getOwnedTaskOrThrow(args.sessionID, args.taskID)
    await this.assertManagedOwnership(task)

    const killResult = await this.runTmux(['kill-window', '-t', task.windowID], {
      check: false,
    })

    const now = new Date().toISOString()
    task.updatedAt = now
    task.exitedAt = now
    task.status = 'killed'

    if (args.cleanup) {
      const session = this.sessions.get(args.sessionID)
      session?.tasks.delete(task.id)
      if (session && session.tasks.size === 0) {
        await this.cleanupSession(args.sessionID)
      }
    }

    return {
      taskID: task.id,
      windowID: task.windowID,
      paneID: task.paneID,
      cleanup: args.cleanup,
      killExitCode: killResult.exitCode,
    }
  }

  async handleEvent(event: Event) {
    if (event.type !== 'session.deleted') {
      return
    }
    const sessionID = event.properties.info.id
    await this.cleanupSession(sessionID)
  }

  async cleanupSession(opencodeSessionID: string) {
    const session = this.sessions.get(opencodeSessionID)
    if (!session) {
      return
    }

    for (const task of session.tasks.values()) {
      await this.runTmux(['kill-window', '-t', task.windowID], { check: false })
    }

    const owned = await this.verifySessionOwnership(session.tmuxSessionName, opencodeSessionID)
    if (owned) {
      await this.runTmux(['kill-session', '-t', session.tmuxSessionName], { check: false })
    }

    session.tasks.clear()
    this.sessions.delete(opencodeSessionID)
  }

  private async pollForExitedTasks() {
    if (this.notifyInFlight) {
      return
    }

    this.notifyInFlight = true
    try {
      await this.refreshTaskStates()
      for (const session of this.sessions.values()) {
        for (const task of session.tasks.values()) {
          if (task.status !== 'exited' || !task.notifyOnExit || task.notified) {
            continue
          }
          await this.emitExitNotification(task)
          task.notified = true
          task.updatedAt = new Date().toISOString()
        }
      }
    } finally {
      this.notifyInFlight = false
    }
  }

  private async refreshTaskStates() {
    const runningTasks: TaskRecord[] = []
    for (const session of this.sessions.values()) {
      for (const task of session.tasks.values()) {
        if (task.status === 'running') {
          runningTasks.push(task)
        }
      }
    }

    if (runningTasks.length === 0) {
      return
    }

    const paneMap = await this.getPaneSnapshotMap()
    const now = new Date().toISOString()

    for (const task of runningTasks) {
      const pane = paneMap.get(task.paneID)
      if (!pane) {
        task.status = 'exited'
        task.updatedAt = now
        task.exitedAt = now
        continue
      }

      if (pane.paneDead) {
        task.status = 'exited'
        task.updatedAt = now
        task.exitedAt = now
        task.exitCode = pane.paneDeadStatus
        task.exitSignal = pane.paneDeadSignal
      }
    }
  }

  private async emitExitNotification(task: TaskRecord) {
    const output = await this.capturePane(task.paneID)
    const lines = output === '' ? [] : output.split(/\r?\n/)
    const lastNonEmptyLine = [...lines].reverse().find((line) => line.trim().length > 0) ?? ''

    const block = [
      '<tmux_exited>',
      `task_id: ${task.id}`,
      `session: ${task.tmuxSessionName}`,
      `window: ${task.windowID}`,
      `pane: ${task.paneID}`,
      `exit_code: ${task.exitCode ?? ''}`,
      `exit_signal: ${task.exitSignal ?? ''}`,
      `output_lines: ${lines.length}`,
      `last_line: ${lastNonEmptyLine}`,
      '</tmux_exited>',
    ].join('\n')

    await this.pluginInput.client.session.promptAsync({
      path: { id: task.opencodeSessionID },
      body: {
        agent: task.agent,
        noReply: true,
        parts: [
          {
            type: 'text',
            text: block,
            synthetic: true,
          },
        ],
      },
    })
  }

  private async getPaneSnapshotMap(): Promise<Map<string, PaneSnapshot>> {
    const listed = await this.runTmux(
      [
        'list-panes',
        '-a',
        '-F',
        '#{session_name}\t#{window_id}\t#{window_name}\t#{pane_id}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_dead_signal}',
      ],
      { check: false },
    )

    if (listed.exitCode !== 0 || listed.stdout.trim() === '') {
      return new Map()
    }

    const map = new Map<string, PaneSnapshot>()
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line.trim()) {
        continue
      }
      const [sessionName = '', windowID = '', windowName = '', paneID = '', paneDead = '', paneDeadStatus = '', paneDeadSignal = ''] = line.split('\t')
      map.set(paneID, {
        sessionName,
        windowID,
        windowName,
        paneID,
        paneDead: paneDead === '1',
        paneDeadStatus: toMaybeInt(paneDeadStatus),
        paneDeadSignal: toMaybeInt(paneDeadSignal),
      })
    }
    return map
  }

  private async getOwnedTaskOrThrow(sessionID: string, taskID: string): Promise<TaskRecord> {
    const session = this.sessions.get(sessionID)
    if (!session) {
      throw new TmuxError('session_not_found')
    }

    const task = session.tasks.get(taskID)
    if (!task) {
      throw new TmuxError('task_not_found')
    }
    return task
  }

  private async assertManagedOwnership(task: TaskRecord) {
    const sessionOwned = await this.verifySessionOwnership(task.tmuxSessionName, task.opencodeSessionID)
    if (!sessionOwned) {
      throw new TmuxError('ownership_mismatch')
    }

    const paneManaged = await this.readOption('pane', task.paneID, MANAGED_OPTION)
    const paneOwner = await this.readOption('pane', task.paneID, OWNER_OPTION)
    if (paneManaged !== '1' || paneOwner !== task.opencodeSessionID) {
      throw new TmuxError('ownership_mismatch')
    }
  }

  private async verifySessionOwnership(
    tmuxSessionName: string,
    expectedOwner: string,
  ): Promise<boolean> {
    const managed = await this.readOption('session', tmuxSessionName, MANAGED_OPTION)
    const owner = await this.readOption('session', tmuxSessionName, OWNER_OPTION)
    return managed === '1' && owner === expectedOwner
  }

  private async getOrCreateSession(
    opencodeSessionID: string,
    workdir: string,
    initialTask?: {
      command: string
      commandArgs: string[]
      env?: Record<string, string>
      title: string
    },
  ): Promise<SessionState> {
    const existing = this.sessions.get(opencodeSessionID)
    if (existing) {
      return existing
    }

    const city = await this.allocateCity(opencodeSessionID)
    const tmuxSessionName = `cursed_${city}`

    const createCmd = buildShellCommand(
      initialTask?.command ?? 'bash',
      initialTask?.commandArgs ?? [],
      initialTask?.env,
    )

    await this.runTmux([
      'new-session',
      '-d',
      '-s',
      tmuxSessionName,
      '-n',
      this.toWindowName(initialTask?.title ?? 'task_0'),
      '-c',
      workdir,
      createCmd,
    ])

    await this.markManagedSession(tmuxSessionName, opencodeSessionID)

    const session: SessionState = {
      opencodeSessionID,
      tmuxSessionName,
      city,
      nextTaskNumber: 1,
      tasks: new Map(),
    }
    this.sessions.set(opencodeSessionID, session)
    return session
  }

  private async allocateCity(opencodeSessionID: string): Promise<string> {
    const start = deterministicIndex(opencodeSessionID, CALIFORNIA_CITIES.length)
    const occupied = await this.listOccupiedCursedSessions()

    for (let offset = 0; offset < CALIFORNIA_CITIES.length; offset += 1) {
      const idx = (start + offset) % CALIFORNIA_CITIES.length
      const city = CALIFORNIA_CITIES[idx]
      const sessionName = `cursed_${city}`
      if (!occupied.has(sessionName)) {
        return city
      }
    }

    throw new TmuxError('city_pool_exhausted')
  }

  private async listOccupiedCursedSessions(): Promise<Set<string>> {
    const result = await this.runTmux(['list-sessions', '-F', '#{session_name}'], {
      check: false,
    })

    if (result.exitCode !== 0 || result.stdout.trim() === '') {
      return new Set()
    }

    const names = result.stdout
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter((name) => name.startsWith('cursed_'))

    return new Set(names)
  }

  private async markManagedSession(tmuxSessionName: string, opencodeSessionID: string) {
    await this.runTmux(['set-option', '-t', tmuxSessionName, MANAGED_OPTION, '1'])
    await this.runTmux(['set-option', '-t', tmuxSessionName, OWNER_OPTION, opencodeSessionID])
    await this.runTmux(['set-option', '-t', tmuxSessionName, 'remain-on-exit', 'on'])
  }

  private async markManagedWindowAndPane(
    tmuxSessionName: string,
    windowID: string,
    paneID: string,
  ) {
    const owner = await this.readOption('session', tmuxSessionName, OWNER_OPTION)
    if (!owner) {
      throw new TmuxError('ownership_mismatch')
    }

    await this.runTmux(['set-option', '-w', '-t', windowID, MANAGED_OPTION, '1'])
    await this.runTmux(['set-option', '-w', '-t', windowID, OWNER_OPTION, owner])
    await this.runTmux(['set-option', '-p', '-t', paneID, MANAGED_OPTION, '1'])
    await this.runTmux(['set-option', '-p', '-t', paneID, OWNER_OPTION, owner])
  }

  private async capturePane(paneID: string): Promise<string> {
    const result = await this.runTmux(['capture-pane', '-p', '-t', paneID, '-S', '-'], {
      check: false,
    })
    if (result.exitCode !== 0) {
      return ''
    }
    return result.stdout.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }

  private async readOption(
    scope: 'session' | 'window' | 'pane',
    target: string,
    option: string,
  ): Promise<string | undefined> {
    const args = ['show-options']
    if (scope === 'window') {
      args.push('-w')
    }
    if (scope === 'pane') {
      args.push('-p')
    }
    args.push('-v', '-t', target, option)

    const result = await this.runTmux(args, { check: false })
    if (result.exitCode !== 0) {
      return undefined
    }
    const value = result.stdout.trim()
    return value.length > 0 ? value : undefined
  }

  private toWindowName(title: string): string {
    const safe = title
      .trim()
      .replace(/\s+/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 40)
    return safe || 'task'
  }

  private async runTmux(args: string[], options?: { check?: boolean }): Promise<TmuxRunResult> {
    const check = options?.check ?? true

    const result = await new Promise<TmuxRunResult>((resolve, reject) => {
      execFile('tmux', ['-L', TMUX_SOCKET, ...args], (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, exitCode: 0 })
          return
        }

        const err = error as NodeJS.ErrnoException & { code?: string | number }
        if (err.code === 'ENOENT') {
          reject(new TmuxError('tmux_not_installed'))
          return
        }

        const exitCode = typeof err.code === 'number' ? err.code : 1
        if (check) {
          reject(
            new TmuxError(
              'tmux_command_failed',
              `tmux command failed (${args.join(' ')}): ${stderr || stdout || String(error)}`,
            ),
          )
          return
        }

        resolve({ stdout, stderr, exitCode })
      })
    })

    return {
      ...result,
      stdout: result.stdout.trimEnd(),
      stderr: result.stderr.trimEnd(),
    }
  }
}

function toMaybeInt(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10)
  if (Number.isNaN(parsed)) {
    return undefined
  }
  return parsed
}

function deterministicIndex(value: string, size: number): number {
  let hash = 2166136261
  for (let idx = 0; idx < value.length; idx += 1) {
    hash ^= value.charCodeAt(idx)
    hash +=
      (hash << 1) +
      (hash << 4) +
      (hash << 7) +
      (hash << 8) +
      (hash << 24)
  }
  return Math.abs(hash >>> 0) % size
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

function buildShellCommand(command: string, args: string[], env?: Record<string, string>): string {
  const cmd = [command, ...args].map(shellQuote).join(' ')
  const entries = Object.entries(env ?? {})
  if (entries.length === 0) {
    return cmd
  }
  const envPrefix = entries
    .map(([key, val]) => `${shellQuote(`${key}=${val}`)}`)
    .join(' ')
  return `env ${envPrefix} ${cmd}`
}

function decodeEscapes(value: string): string {
  let output = ''
  for (let idx = 0; idx < value.length; idx += 1) {
    const ch = value[idx]
    if (ch !== '\\' || idx + 1 >= value.length) {
      output += ch
      continue
    }

    const next = value[idx + 1]
    if (next === 'n') {
      output += '\n'
      idx += 1
      continue
    }
    if (next === 'r') {
      output += '\r'
      idx += 1
      continue
    }
    if (next === 't') {
      output += '\t'
      idx += 1
      continue
    }
    if (next === 'x' && idx + 3 < value.length) {
      const hex = value.slice(idx + 2, idx + 4)
      const parsed = Number.parseInt(hex, 16)
      if (!Number.isNaN(parsed)) {
        output += String.fromCharCode(parsed)
        idx += 3
        continue
      }
    }

    output += next
    idx += 1
  }
  return output
}

function splitSendSegments(
  value: string,
): Array<{ type: 'literal'; value: string } | { type: 'key'; value: string }> {
  const segments: Array<{ type: 'literal'; value: string } | { type: 'key'; value: string }> = []
  let currentLiteral = ''

  const flushLiteral = () => {
    if (currentLiteral.length > 0) {
      segments.push({ type: 'literal', value: currentLiteral })
      currentLiteral = ''
    }
  }

  for (let idx = 0; idx < value.length; idx += 1) {
    const ch = value[idx]
    const code = ch.charCodeAt(0)
    if (ch === '\n' || ch === '\r') {
      flushLiteral()
      segments.push({ type: 'key', value: 'C-m' })
      continue
    }
    if (code === 3) {
      flushLiteral()
      segments.push({ type: 'key', value: 'C-c' })
      continue
    }
    if (code === 4) {
      flushLiteral()
      segments.push({ type: 'key', value: 'C-d' })
      continue
    }
    currentLiteral += ch
  }

  flushLiteral()
  return segments
}

function splitFields(value: string): [string, string, string] {
  const [a = '', b = '', c = ''] = value.trim().split(FIELD_SEPARATOR)
  return [a, b, c]
}

function serializeToolResult(data: unknown): string {
  return JSON.stringify(data, null, 2)
}

export const TmuxPlugin: Plugin = async (pluginInput) => {
  const manager = new TmuxManager(pluginInput)

  return {
    event: async ({ event }) => {
      await manager.handleEvent(event)
    },
    tool: {
      tmux_spawn: tool({
        description: 'Spawn a command in a managed tmux window',
        args: {
          command: tool.schema.string().min(1),
          args: tool.schema.array(tool.schema.string()).optional(),
          workdir: tool.schema.string().optional(),
          env: tool.schema
            .record(tool.schema.string(), tool.schema.string())
            .optional(),
          title: tool.schema.string().optional(),
          description: tool.schema.string().min(1),
          notifyOnExit: tool.schema.boolean().optional(),
        },
        execute: async (args, context) => {
          const workdir = args.workdir ?? context.directory
          const commandArgs = args.args ?? []
          const title = args.title ?? args.command
          const created = await manager.spawn({
            command: args.command,
            commandArgs,
            workdir,
            env: args.env,
            title,
            notifyOnExit: args.notifyOnExit ?? false,
            context,
          })

          return serializeToolResult({
            id: created.id,
            status: created.status,
            sessionName: created.tmuxSessionName,
            city: created.city,
            windowID: created.windowID,
            paneID: created.paneID,
            title: created.title,
            command: created.command,
            args: created.args,
            workdir: created.workdir,
            createdAt: created.createdAt,
            notifyOnExit: created.notifyOnExit,
          })
        },
      }),
      tmux_list: tool({
        description: 'List managed tmux tasks for this session',
        args: {},
        execute: async (_, context) => {
          const tasks = await manager.list(context.sessionID)
          return serializeToolResult({
            sessionID: context.sessionID,
            count: tasks.length,
            tasks: tasks.map((task) => ({
              id: task.id,
              status: task.status,
              sessionName: task.tmuxSessionName,
              windowID: task.windowID,
              paneID: task.paneID,
              title: task.title,
              command: task.command,
              args: task.args,
              workdir: task.workdir,
              notifyOnExit: task.notifyOnExit,
              createdAt: task.createdAt,
              updatedAt: task.updatedAt,
              exitedAt: task.exitedAt,
              exitCode: task.exitCode,
              exitSignal: task.exitSignal,
            })),
          })
        },
      }),
      tmux_read: tool({
        description: 'Read output from a managed tmux pane',
        args: {
          id: tool.schema.string().min(1),
          offset: tool.schema.number().int().nonnegative().optional(),
          limit: tool.schema.number().int().positive().optional(),
          pattern: tool.schema.string().optional(),
          ignoreCase: tool.schema.boolean().optional(),
        },
        execute: async (args, context) => {
          const result = await manager.read({
            sessionID: context.sessionID,
            taskID: args.id,
            offset: args.offset ?? 0,
            limit: args.limit ?? DEFAULT_READ_LIMIT,
            pattern: args.pattern,
            ignoreCase: args.ignoreCase,
          })
          return serializeToolResult(result)
        },
      }),
      tmux_write: tool({
        description: 'Send input to a managed tmux pane',
        args: {
          id: tool.schema.string().min(1),
          data: tool.schema.string(),
        },
        execute: async (args, context) => {
          const result = await manager.write({
            sessionID: context.sessionID,
            taskID: args.id,
            data: args.data,
          })
          return serializeToolResult(result)
        },
      }),
      tmux_kill: tool({
        description: 'Kill a managed tmux task window',
        args: {
          id: tool.schema.string().min(1),
          cleanup: tool.schema.boolean().optional(),
        },
        execute: async (args, context) => {
          const result = await manager.kill({
            sessionID: context.sessionID,
            taskID: args.id,
            cleanup: args.cleanup ?? false,
          })
          return serializeToolResult(result)
        },
      }),
    },
  }
}
