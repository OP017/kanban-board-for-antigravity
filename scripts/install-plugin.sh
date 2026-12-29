#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_DIR="${KANBAN_BOARD_PLUGIN_DIR:-$HOME/.gemini/config/plugins/kanban-board}"
TARGET_DIR="${TARGET_DIR%/}"
FORCE_REBUILD=0

for arg in "$@"; do
  case "$arg" in
    --rebuild|-r)
      FORCE_REBUILD=1
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./scripts/install-plugin.sh [--rebuild]

Builds (if needed) and installs the Kanban Board plugin for Antigravity into:
  ${KANBAN_BOARD_PLUGIN_DIR:-$HOME/.gemini/config/plugins/kanban-board}

Options:
  --rebuild, -r   Force rebuilding server/dist/index.js and ui/dist/app.html
  -h, --help      Show this help message
EOF
      exit 0
      ;;
    *)
      echo "[install-plugin] Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[install-plugin] Error: Node.js (>= 20) and npm are required." >&2
  exit 127
fi

install_deps_if_needed() {
  local pkg_dir="$1"
  local needs_install=0
  if [[ ! -d "$pkg_dir/node_modules" ]]; then
    needs_install=1
  elif [[ -f "$pkg_dir/package-lock.json" ]] && {
    [[ ! -f "$pkg_dir/node_modules/.package-lock.json" ]] ||
    [[ "$pkg_dir/package-lock.json" -nt "$pkg_dir/node_modules/.package-lock.json" ]]
  }; then
    needs_install=1
  fi

  if [[ "$needs_install" -eq 1 ]]; then
    echo "[install-plugin] Installing dependencies in $(basename "$pkg_dir")..."
    if [[ -f "$pkg_dir/package-lock.json" ]]; then
      (cd "$pkg_dir" && npm ci --no-audit --no-fund)
    else
      (cd "$pkg_dir" && npm install --no-audit --no-fund)
    fi
  fi
}

SERVER_BUNDLE="$REPO_ROOT/server/dist/index.js"
UI_BUNDLE="$REPO_ROOT/ui/dist/app.html"

if [[ "$FORCE_REBUILD" -eq 1 || ! -f "$SERVER_BUNDLE" ]]; then
  install_deps_if_needed "$REPO_ROOT/server"
  echo "[install-plugin] Building server bundle..."
  (cd "$REPO_ROOT/server" && npm run build)
fi

if [[ "$FORCE_REBUILD" -eq 1 || ! -f "$UI_BUNDLE" ]]; then
  install_deps_if_needed "$REPO_ROOT/ui"
  echo "[install-plugin] Building UI bundle..."
  (cd "$REPO_ROOT/ui" && npm run build)
fi

PARENT_DIR="$(dirname "$TARGET_DIR")"
mkdir -p "$PARENT_DIR"

STAGE_DIR="$(mktemp -d "${TARGET_DIR}.stage.XXXXXX")"
cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

mkdir -p "$STAGE_DIR/assets" "$STAGE_DIR/bin" "$STAGE_DIR/dist/server" "$STAGE_DIR/dist/ui" "$STAGE_DIR/skills/kanban-board"

cp "$REPO_ROOT/plugin/plugin.json" "$STAGE_DIR/plugin.json"
cp "$REPO_ROOT/plugin/mcp_config.json" "$STAGE_DIR/mcp_config.json"
cp "$REPO_ROOT/plugin/README.md" "$STAGE_DIR/README.md"
cp "$REPO_ROOT/plugin/assets/logo.svg" "$STAGE_DIR/assets/logo.svg"
cp "$REPO_ROOT/plugin/bin/kanban-board-server" "$STAGE_DIR/bin/kanban-board-server"
cp "$REPO_ROOT/plugin/skills/kanban-board/SKILL.md" "$STAGE_DIR/skills/kanban-board/SKILL.md"
cp "$SERVER_BUNDLE" "$STAGE_DIR/dist/server/index.js"
cp "$UI_BUNDLE" "$STAGE_DIR/dist/ui/app.html"

chmod 755 "$STAGE_DIR"
chmod +x "$STAGE_DIR/bin/kanban-board-server"

BACKUP_DIR=""
if [[ -e "$TARGET_DIR" ]]; then
  BACKUP_DIR="${TARGET_DIR}.bak.$$"
  mv "$TARGET_DIR" "$BACKUP_DIR"
fi

if mv "$STAGE_DIR" "$TARGET_DIR"; then
  trap - EXIT
  if [[ -n "$BACKUP_DIR" && -e "$BACKUP_DIR" ]]; then
    rm -rf "$BACKUP_DIR"
  fi
  echo "[install-plugin] Installed Kanban Board plugin to: $TARGET_DIR"
else
  if [[ -n "$BACKUP_DIR" && -e "$BACKUP_DIR" ]]; then
    mv "$BACKUP_DIR" "$TARGET_DIR"
  fi
  echo "[install-plugin] Failed to swap plugin directory." >&2
  exit 1
fi
