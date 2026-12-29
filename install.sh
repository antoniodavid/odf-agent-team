#!/usr/bin/env bash
set -euo pipefail

# ODF v2 Multi-Harness Installer Wrapper
# Delegates to bin/install.mjs when Node >= 18 is available (supports interactive menu + v1 backup).
# Works both inside a local checkout and remotely via `curl -fsSL .../install.sh | bash`.

SOURCE="${BASH_SOURCE[0]-}"
if [[ -n "$SOURCE" && -f "$SOURCE" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "$SOURCE")" && pwd)"
else
  SCRIPT_DIR=""
fi

AGENTS=(
  "odoo-engineer.md"
  "odoo-reviewer.md"
)

COMMANDS=(
  "odoo-fix.md"
  "odoo-migrate.md"
  "odoo-mockup.md"
  "odoo-review.md"
  "odoo-spec.md"
)

SKILLS=(
  "doodba"
  "doodba-swarm"
  "oca-conventions"
  "oca-migration"
  "odoo-business-flows"
  "odoo-discovery"
  "odoo-modeling"
  "odoo-review"
  "odoo-security"
  "odoo-testing"
  "odoo-views-owl"
  "odoo-workflow"
)

# Remote bootstrap when executed via curl | bash (no local skills/ directory)
TMP_DIR=""
cleanup_tmp() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup_tmp EXIT

if [[ -z "$SCRIPT_DIR" || ! -d "$SCRIPT_DIR/skills" ]]; then
  ODF_REF="${ODF_REF:-main}"
  TMP_DIR="$(mktemp -d)"
  TARBALL_URL="https://github.com/antoniodavid/odf-agent-team/archive/refs/heads/${ODF_REF}.tar.gz"
  if [[ "$ODF_REF" == v* ]]; then
    TARBALL_URL="https://github.com/antoniodavid/odf-agent-team/archive/refs/tags/${ODF_REF}.tar.gz"
  fi
  echo "Downloading ODF (${ODF_REF}) from ${TARBALL_URL}..."
  curl -fsSL "$TARBALL_URL" | tar -xz -C "$TMP_DIR"
  SCRIPT_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$SCRIPT_DIR" || ! -d "$SCRIPT_DIR/skills" ]]; then
    echo "Error: failed to unpack ODF archive from ${TARBALL_URL}" >&2
    exit 1
  fi
fi

# Prefer the zero-dependency Node CLI when available (interactive menu, multi-target, v1 migration)
if [[ -f "$SCRIPT_DIR/bin/install.mjs" ]] && command -v node >/dev/null 2>&1; then
  exec node "$SCRIPT_DIR/bin/install.mjs" "$@"
fi

# Pure-bash fallback (when Node is unavailable)
TARGET=""
TARGET_DIR=""
BIN_DIR=""
WITH_DOODBA_WT=0
DIR_EXPLICIT=0
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: ./install.sh --target <opencode|antigravity|pi|claude|codex|agents|all|project> [options]

Targets:
  opencode              Install agents, commands, and skills into OpenCode config
                        (default: ${XDG_CONFIG_HOME:-$HOME/.config}/opencode)
  antigravity           Install plugin rules + 12 ODF v2 skills (~/.agents/skills)
  agents                Install only the 12 ODF v2 skills into ~/.agents/skills
  pi                    Install 2 Pi-native agents + 12 ODF v2 skills into ~/.pi/agent
  claude                Install only the 12 ODF v2 skills into ~/.claude/skills
  codex                 Install only the 12 ODF v2 skills into ~/.codex/skills
  all                   Install into every detected harness
  project <dir>         Install an isolated pilot inside <dir> (.opencode + .agents/skills)

Options:
  --dir <path>          Override target directory
  --with-doodba-wt      Opt-in: install/uninstall optional doodba-wt CLI (Python 3 stdlib)
  --bin-dir <path>      Destination bin dir for --with-doodba-wt (default: ~/.local/bin)
  --dry-run             Print planned actions without writing or deleting files
  --uninstall           Remove only ODF v2 managed files (preserves unrelated user files)
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "Error: --target requires a non-empty value" >&2
        exit 1
      fi
      TARGET="$2"
      shift 2
      ;;
    --dir)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "Error: --dir requires a non-empty path (check for unset shell variables)" >&2
        exit 1
      fi
      TARGET_DIR="$2"
      DIR_EXPLICIT=1
      shift 2
      ;;
    --with-doodba-wt)
      WITH_DOODBA_WT=1
      shift
      ;;
    --bin-dir)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "Error: --bin-dir requires a non-empty path" >&2
        exit 1
      fi
      BIN_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      if [[ "$TARGET" == "project" && -z "$TARGET_DIR" && "$1" != -* ]]; then
        TARGET_DIR="$1"
        shift
      else
        echo "Error: unknown argument: $1" >&2
        usage >&2
        exit 1
      fi
      ;;
  esac
done

if [[ "$DIR_EXPLICIT" -eq 1 && -z "$TARGET_DIR" ]]; then
  echo "Error: --dir requires a non-empty path (check for unset shell variables)" >&2
  exit 1
fi

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

install_file() {
  local src="$1" dst="$2"
  run mkdir -p "$(dirname "$dst")"
  run cp "$src" "$dst"
}

install_skill() {
  local skill="$1" dest_root="$2"
  run mkdir -p "$dest_root"
  run rm -rf "$dest_root/$skill"
  run cp -r "$SCRIPT_DIR/skills/$skill" "$dest_root/$skill"
}

remove_path() {
  local target_path="$1"
  if [[ -e "$target_path" || -L "$target_path" ]]; then
    run rm -rf "$target_path"
  fi
}

install_opencode_bundle() {
  local base="$1"
  for agent in "${AGENTS[@]}"; do
    install_file "$SCRIPT_DIR/agents/$agent" "$base/agents/$agent"
  done
  for cmd in "${COMMANDS[@]}"; do
    install_file "$SCRIPT_DIR/commands/$cmd" "$base/commands/$cmd"
  done
  for skill in "${SKILLS[@]}"; do
    install_skill "$skill" "$base/skills"
  done
}

uninstall_opencode_bundle() {
  local base="$1"
  for agent in "${AGENTS[@]}"; do
    remove_path "$base/agents/$agent"
  done
  for cmd in "${COMMANDS[@]}"; do
    remove_path "$base/commands/$cmd"
  done
  for skill in "${SKILLS[@]}"; do
    remove_path "$base/skills/$skill"
  done
}

handle_one() {
  local t="$1" dest=""
  case "$t" in
    opencode) dest="${TARGET_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}" ;;
    antigravity|agents) dest="${TARGET_DIR:-$HOME/.agents/skills}" ;;
    pi) dest="${TARGET_DIR:-$HOME/.pi/agent}" ;;
    claude) dest="${TARGET_DIR:-$HOME/.claude/skills}" ;;
    codex) dest="${TARGET_DIR:-$HOME/.codex/skills}" ;;
    project)
      if [[ -z "$TARGET_DIR" ]]; then
        echo "Error: --target project requires a project directory" >&2
        exit 1
      fi
      dest="$TARGET_DIR"
      ;;
    *)
      echo "Error: unknown target: $t" >&2
      usage >&2
      exit 1
      ;;
  esac

  if [[ "$UNINSTALL" -eq 1 ]]; then
    echo "Uninstalling ODF v2 from target '$t' ($dest)..."
    if [[ "$t" == "opencode" ]]; then
      uninstall_opencode_bundle "$dest"
    elif [[ "$t" == "pi" ]]; then
      for skill in "${SKILLS[@]}"; do remove_path "$dest/skills/$skill"; done
      for agent in "${AGENTS[@]}"; do remove_path "$dest/agents/$agent"; done
    elif [[ "$t" == "project" ]]; then
      uninstall_opencode_bundle "$dest/.opencode"
      for skill in "${SKILLS[@]}"; do remove_path "$dest/.agents/skills/$skill"; done
    else
      for skill in "${SKILLS[@]}"; do remove_path "$dest/$skill"; done
    fi
    echo "Uninstall complete."
  else
    echo "Installing ODF v2 for target '$t' ($dest)..."
    if [[ "$t" == "opencode" ]]; then
      install_opencode_bundle "$dest"
    elif [[ "$t" == "pi" ]]; then
      for skill in "${SKILLS[@]}"; do install_skill "$skill" "$dest/skills"; done
    elif [[ "$t" == "project" ]]; then
      install_opencode_bundle "$dest/.opencode"
      for skill in "${SKILLS[@]}"; do install_skill "$skill" "$dest/.agents/skills"; done
    else
      for skill in "${SKILLS[@]}"; do install_skill "$skill" "$dest"; done
    fi
    echo "Install complete (${#SKILLS[@]} skills)."
  fi
}

if [[ "$TARGET" == "all" ]]; then
  FOUND=()
  [[ -d "${XDG_CONFIG_HOME:-$HOME/.config}/opencode" ]] && FOUND+=("opencode")
  [[ -d "$HOME/.agents" ]] && FOUND+=("antigravity")
  [[ -d "$HOME/.pi/agent" ]] && FOUND+=("pi")
  [[ -d "$HOME/.claude" ]] && FOUND+=("claude")
  [[ -d "$HOME/.codex" ]] && FOUND+=("codex")
  if [[ ${#FOUND[@]} -eq 0 ]]; then
    FOUND=("opencode" "antigravity")
  fi
  for t in "${FOUND[@]}"; do
    handle_one "$t"
  done
else
  handle_one "$TARGET"
fi

if [[ "$WITH_DOODBA_WT" -eq 1 ]]; then
  DEST_BIN="${BIN_DIR:-${XDG_BIN_HOME:-$HOME/.local/bin}}"
  if [[ "$UNINSTALL" -eq 1 ]]; then
    remove_path "$DEST_BIN/doodba-wt"
  else
    install_file "$SCRIPT_DIR/extras/doodba-wt" "$DEST_BIN/doodba-wt"
    run chmod +x "$DEST_BIN/doodba-wt"
  fi
fi
