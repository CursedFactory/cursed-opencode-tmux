#!/usr/bin/env bash
set -euo pipefail

echo "Starting smoke test for tmux plugin..."

npm install --silent
mkdir -p .tmp-smoke

cat > .tmp-smoke/smoke-plugin.mjs <<'NODE'
import { execFileSync } from 'node:child_process'
import { TmuxPlugin } from '../src/plugin.ts'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const notifications = []
const plugin = await TmuxPlugin({
  client: {
    session: {
      promptAsync: async (payload) => {
        notifications.push(payload)
      },
    },
  },
  project: /** @type {any} */ ({}),
  directory: process.cwd(),
  worktree: process.cwd(),
  serverUrl: new URL('http://localhost'),
  $: /** @type {any} */ (undefined),
})

const context = {
  sessionID: 'smoke_session',
  messageID: 'msg_smoke',
  agent: 'smoke-agent',
  directory: process.cwd(),
  worktree: process.cwd(),
  abort: new AbortController().signal,
  metadata: () => {},
  ask: async () => {},
}

const spawnRaw = await plugin.tool.tmux_spawn.execute(
  {
    command: 'bash',
    args: [],
    title: 'smoke_plugin',
    description: 'Smoke test session',
    notifyOnExit: true,
  },
  context,
)

const spawned = JSON.parse(spawnRaw)
if (!spawned.id) {
  throw new Error('tmux_spawn did not return task id')
}
console.log('Spawned task:', spawned.id)

const listBefore = JSON.parse(await plugin.tool.tmux_list.execute({}, context))
if (listBefore.count < 1) {
  throw new Error('tmux_list returned no tasks after spawn')
}

await plugin.tool.tmux_write.execute({ id: spawned.id, data: 'echo plugin_roundtrip\\n' }, context)
await sleep(300)

const readRoundtrip = JSON.parse(
  await plugin.tool.tmux_read.execute({ id: spawned.id, pattern: 'plugin_roundtrip' }, context),
)
if (readRoundtrip.matchedLines < 1) {
  throw new Error('tmux_write/tmux_read roundtrip failed')
}
console.log('Roundtrip matched lines:', readRoundtrip.matchedLines)

await plugin.tool.tmux_write.execute({ id: spawned.id, data: 'exit\\n' }, context)

const waitUntil = Date.now() + 8000
while (notifications.length === 0 && Date.now() < waitUntil) {
  await sleep(300)
}

if (notifications.length !== 1) {
  throw new Error(`Expected exactly one notifyOnExit event, got ${notifications.length}`)
}

const note = notifications[0]?.body?.parts?.[0]?.text ?? ''
if (!String(note).includes('<tmux_exited>')) {
  throw new Error('notifyOnExit payload missing <tmux_exited> block')
}
console.log('notifyOnExit event emitted once')

await plugin.tool.tmux_kill.execute({ id: spawned.id, cleanup: true }, context)

execFileSync('tmux', ['-L', 'cursed-opencode', 'new-session', '-d', '-s', 'unmanaged_smoke'], {
  stdio: 'ignore',
})

await plugin.event?.({
  event: {
    type: 'session.deleted',
    properties: {
      info: {
        id: context.sessionID,
      },
    },
  },
})

execFileSync('tmux', ['-L', 'cursed-opencode', 'has-session', '-t', 'unmanaged_smoke'])
execFileSync('tmux', ['-L', 'cursed-opencode', 'kill-session', '-t', 'unmanaged_smoke'])

console.log('Managed cleanup completed without touching unmanaged session')
NODE

bun .tmp-smoke/smoke-plugin.mjs

echo "Plugin smoke test completed successfully."
