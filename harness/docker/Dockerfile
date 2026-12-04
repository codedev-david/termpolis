# Bench / T4 image: Claude Code pinned, Xvfb + ffmpeg, Electron runtime libs, Playwright,
# and (optionally) a Termpolis .deb. Built by harness/bin/bench-image; never pushed anywhere.
#
# Build context (staged by bench-image): this Dockerfile, harness/ and pkg/ (pkg/ holds at most
# one termpolis_*.deb; empty for an image without the app).
FROM ubuntu:24.04

ARG CLAUDE_CODE_VERSION
ARG NODE_MAJOR=22

ENV DEBIAN_FRONTEND=noninteractive TZ=America/New_York LANG=C.UTF-8 LC_ALL=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg git tmux jq procps less xz-utils unzip \
      python3 python3-venv python3-pip \
      xvfb xauth x11-utils ffmpeg dbus-x11 fonts-dejavu-core fonts-noto-color-emoji \
      libnss3 libgtk-3-0t64 libasound2t64 libgbm1 libxss1 libxtst6 libnotify4 libsecret-1-0 \
      libatspi2.0-0t64 libatk-bridge2.0-0t64 libdrm2 libxkbfile1 libuuid1 xdg-utils \
 && curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

# Claude Code, pinned. The version is a required build argument: no "latest" in a bench image.
RUN test -n "$CLAUDE_CODE_VERSION" \
 && npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && claude --version

# uv for the task environments (Python pinned per task by the task files).
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

# Termpolis, from the .deb handed to the build (if any). apt resolves its declared dependencies.
COPY pkg/ /tmp/pkg/
RUN set -e; deb=$(ls /tmp/pkg/*.deb 2>/dev/null | head -1 || true); \
    if [ -n "$deb" ]; then \
      if [ -f /tmp/pkg/expected.sha256 ]; then \
        echo "$(cat /tmp/pkg/expected.sha256)  $deb" | sha256sum -c - || { echo "DEB SHA256 MISMATCH: not installing"; exit 1; }; \
      fi; \
      apt-get update && apt-get install -y --no-install-recommends "$deb" && rm -rf /var/lib/apt/lists/*; \
      sha256sum "$deb" | cut -d' ' -f1 > /opt/termpolis-deb.sha256; \
      dpkg-query -W -f='${Version}\n' termpolis > /opt/termpolis-deb.version; \
    fi; rm -rf /tmp/pkg

# The harness, and Playwright for driving Electron (no browser download: _electron only).
COPY harness/ /opt/bench/harness/
# Declared late on purpose: an ARG busts the cache of every RUN after it.
ARG PLAYWRIGHT_VERSION=1.58.2
RUN cd /opt/bench && printf '{"name":"bench-driver","private":true}\n' > package.json \
 && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-fund --no-audit "playwright@${PLAYWRIGHT_VERSION}" \
 && chmod -R a+rX /opt/bench && chmod 755 /opt/bench/harness/bin/* /opt/bench/harness/mock/bin/*

ARG DEB_LABEL=none
RUN useradd -m -u 1001 -s /bin/bash bench

# Image facts, for the record of every run.
RUN { echo "claude_code=$(claude --version | head -1)"; \
      echo "node=$(node --version)"; \
      echo "playwright=${PLAYWRIGHT_VERSION}"; \
      echo "termpolis_deb_label=${DEB_LABEL}"; \
      echo "termpolis_deb_version=$(cat /opt/termpolis-deb.version 2>/dev/null || echo none)"; \
      echo "termpolis_deb_sha256=$(cat /opt/termpolis-deb.sha256 2>/dev/null || echo none)"; \
      echo "termpolis_bin=$(ls /opt/Termpolis/termpolis 2>/dev/null || echo none)"; \
      echo "ffmpeg=$(ffmpeg -version | head -1 | cut -d' ' -f3)"; \
      echo "xvfb=$(dpkg-query -W -f='${Version}' xvfb)"; \
    } > /opt/bench/IMAGE_INFO && cat /opt/bench/IMAGE_INFO

USER bench
WORKDIR /home/bench
# No auto-update of Claude Code or Termpolis mid-run; telemetry off for Termpolis is seeded per run.
ENV DISABLE_AUTOUPDATER=1 TERMPOLIS_SKIP_UPDATER=1 XDG_CONFIG_HOME=/home/bench/.config \
    PATH=/home/bench/.local/bin:/usr/local/bin:/usr/bin:/bin
CMD ["sleep", "infinity"]
