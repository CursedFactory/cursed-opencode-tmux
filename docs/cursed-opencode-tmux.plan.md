# cursed-opencode-tmux Plan

## Final decisions (locked)
- Use a dedicated tmux server socket: `tmux -L cursed-opencode`.
- Use one tmux session per OpenCode session.
- Use one tmux window per spawned task (pane packs can come later).
- Use tmux-native semantics and tags (inspired by `opencode-pty`, not wire-compatible).
- Session name format: `cursed_<california_city>` (no short id suffixes).

## Why this shape
- Dedicated socket gives isolation and safe cleanup (no accidental interference with user tmux sessions).
- Session-per-OpenCode-session keeps ownership and lifecycle straightforward.
- Window-per-task is simplest for addressing, capture, and cleanup.
- Tmux-native notifications avoid compatibility debt.

## tmux primitives we will use
- `session`: container for one OpenCode conversation/runtime.
- `window`: task unit (our default per spawn).
- `pane`: terminal region inside window (future sub-agent packs).

## tmux command/API research summary
- Session creation: `new-session -d -s <name> -c <dir> ...`
- Session existence: `has-session -t <name>`
- Window creation per task: `new-window -d -t <session> ...`
- List sessions: `list-sessions -F <format>`
- List windows/panes: `list-windows -t <session> -F <format>`, `list-panes -a -F <format>`
- Capture output: `capture-pane -p -t <pane> -S <start> -E <end>`
- Write input: `send-keys -t <pane> ...` (supports literals and key tokens like `C-m`, `C-c`)
- Exit persistence: `remain-on-exit` option for dead pane inspection
- Exit status fields via formats: `#{pane_dead}`, `#{pane_dead_status}`, `#{pane_dead_signal}`
- Cleanup: `kill-window`, `kill-pane`, `kill-session` (no `kill-server`)

## Plugin surface (v1)
- `tmux_spawn`
  - Inputs: `command`, `args`, `workdir`, `env`, `title`, `description`, `notifyOnExit`.
  - Creates task window + tracked primary pane.
- `tmux_list`
  - Lists managed tasks (id, session, window, pane, status, command, timestamps).
- `tmux_read`
  - Reads pane output with pagination and optional regex filtering.
- `tmux_write`
  - Sends text/commands/control sequences (`\n`, `\r`, `\x03`, `\x04`) to pane.
- `tmux_kill`
  - Stops task window/pane and optionally removes records (`cleanup`).

## Session naming and allocation
- Name pool is a fixed snake_case list of California city names.
- Allocation strategy:
  1. Hash OpenCode session id to a deterministic start index.
  2. Probe forward circularly for first available `cursed_<city>`.
  3. If all names are occupied, fail with explicit `city_pool_exhausted` error.
- No random suffixes, no short ids.

## California city pool (128 names)
```text
adelanto
agoura_hills
albany
alhambra
aliso_viejo
alturas
amador_city
american_canyon
anaheim
anderson
angels_camp
antioch
apple_valley
arcadia
arcata
arroyo_grande
artesia
arvin
atascadero
atherton
atwater
auburn
avalon
avenal
azusa
bakersfield
baldwin_park
banning
barstow
beaumont
bell
bell_gardens
bellflower
belmont
belvedere
benicia
berkeley
beverly_hills
big_bear_lake
biggs
bishop
blue_lake
blythe
bradbury
brawley
brea
brentwood
brisbane
buellton
buena_park
burbank
burlingame
calabasas
calexico
california_city
calimesa
calipatria
calistoga
camarillo
campbell
canyon_lake
capitola
carlsbad
carmel_by_the_sea
carpinteria
carson
cathedral_city
ceres
cerritos
chico
chino
chino_hills
chowchilla
chula_vista
citrus_heights
claremont
clayton
clearlake
cloverdale
clovis
coachella
coalinga
colfax
colma
colton
commerce
compton
concord
corcoran
corning
corona
coronado
corte_madera
costa_mesa
cotati
covina
crescent_city
cudahy
culver_city
cupertino
cypress
daly_city
dana_point
danville
davis
del_mar
del_rey_oaks
delano
desert_hot_springs
diamond_bar
dinuba
dixon
dorris
dos_palos
downey
duarte
dublin
dunsmuir
east_palo_alto
eastvale
el_cajon
el_centro
el_cerrito
el_monte
el_segundo
elk_grove
emeryville
encinitas
```

## Notify/completion model (pty-inspired)
- Track running tasks in manager state.
- Poll pane state (`list-panes -F`) for transition to dead.
- On transition and `notifyOnExit=true`:
  - compute exit code/signal
  - capture trailing output summary
  - send one completion message to parent OpenCode session/agent
- Notification block shape:
  - `<tmux_exited>`
  - includes task id, exit code, output line count, last non-empty line
  - `</tmux_exited>`

## Safety and ownership rules
- Never run `kill-server`.
- Only kill sessions/windows/panes marked as plugin-managed.
- Mark managed resources with tmux user options (for example `@cursed_managed=1`).
- On OpenCode `session.deleted`, cleanup only managed resources tied to that session.

## Docker + Compose test plan
- Add:
  - `docker/Dockerfile`
  - `docker/compose.yml`
  - `docker/opencode.test.json`
  - `scripts/smoke-tmux.sh`
  - `scripts/smoke-plugin.sh`
- Container includes:
  - `tmux`, `bash`, `git`, `ripgrep`, Node/Bun runtime, `opencode-ai`
  - `TERM=xterm-256color`
- Compose runtime:
  - mounts repo at `/workspace/cursed-opencode-tmux`
  - mounts persistent OpenCode data dir
  - passes provider env vars through
  - sets `OPENCODE_CONFIG` to test config loading local plugin file
- Smoke checks:
  1. raw tmux create/list/write/capture/kill on dedicated socket
  2. plugin `tmux_spawn` + `tmux_list`
  3. plugin `tmux_write` + `tmux_read` roundtrip
  4. `notifyOnExit` event emission exactly once
  5. managed cleanup only

## Implementation order
1. Build tmux command runner + typed manager state.
2. Implement `tmux_spawn` and `tmux_list`.
3. Implement `tmux_read` and `tmux_write`.
4. Implement `tmux_kill` with safe ownership checks.
5. Implement notifier loop and exit message emission.
6. Wire session lifecycle cleanup hooks.
7. Add Docker/Compose harness and smoke scripts.
