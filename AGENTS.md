# AGENTS

- Keep this plugin focused on `tmux` session lifecycle (create, list, send input, capture output, kill).
- Prefer safe defaults and explicit session names; avoid destructive tmux operations by default.
- Follow OpenCode plugin conventions and keep tool contracts small and predictable.
- Mirror proven patterns from `opencode-pty` where possible, replacing PTY internals with tmux primitives.
