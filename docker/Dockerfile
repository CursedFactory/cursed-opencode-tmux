FROM node:20-bookworm-slim

# Install required packages
RUN apt-get update && apt-get install -y --no-install-recommends \
    tmux \
    git \
    ripgrep \
    bash \
    curl \
    unzip \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install Bun runtime
RUN curl -fsSL https://bun.sh/install | bash
ENV PATH="/root/.bun/bin:${PATH}"

# Install opencode-ai CLI (assuming it's available via npm)
RUN npm install -g opencode-ai

# Set TERM
ENV TERM=xterm-256color

# Set working directory
WORKDIR /workspace/cursed-opencode-tmux

# Default command
CMD ["bash"]
