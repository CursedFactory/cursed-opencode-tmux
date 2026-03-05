#!/bin/bash
set -euo pipefail

echo "Starting smoke test for raw tmux operations..."

# Create a new session on dedicated socket
tmux -L cursed-opencode new-session -d -s smoke_test

# List sessions
tmux -L cursed-opencode list-sessions

# Send a command
tmux -L cursed-opencode send-keys -t smoke_test:0.0 "echo 'Hello from tmux smoke test'" C-m

# Wait a bit for output
sleep 1

# Capture pane output
tmux -L cursed-opencode capture-pane -p -t smoke_test:0.0

# Kill the session
tmux -L cursed-opencode kill-session -t smoke_test

echo "Raw tmux smoke test completed successfully."