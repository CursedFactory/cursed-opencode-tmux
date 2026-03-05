# cursed-opencode-tmux

- OpenCode plugin scaffold for tmux-backed background sessions.
- Inspired by `opencode-pty`, but using `tmux` session management instead of PTY sessions.
- Goal: expose small, reliable tmux tools for long-running and interactive workflows.
- Status: bootstrap scaffold (implementation in progress).

## OpenCode Config

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file:///absolute/path/to/cursed-opencode-tmux/index.ts"]
}
```

## Testing

Use Docker Compose for isolated testing:

```bash
cd docker
docker-compose up --build -d
docker-compose exec test ./scripts/smoke-tmux.sh
docker-compose exec test ./scripts/smoke-plugin.sh
docker-compose down
```

The smoke scripts validate raw tmux operations and plugin functionality.
