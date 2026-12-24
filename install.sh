#!/usr/bin/env bash
set -euo pipefail

# ODF v2 Multi-Target Installer
# Zero external dependencies. Removes only explicit ODF v2 files on --uninstall.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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

TARGET=""
TARGET_DIR=""
DIR_EXPLICIT=0
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: ./install.sh --target <opencode|agents|project> [options]

Targets:
  opencode              Install agents, commands, and skills into OpenCode config
                        (default: ${XDG_CONFIG_HOME:-$HOME/.config}/opencode)
  agents                Install only the 11 ODF v2 skills into a shared skills dir
                        (default: $HOME/.agents/skills)
  project <dir>         Install an isolated pilot inside <dir> (.opencode + .agents/skills)
                        without touching global configuration

Options:
  --dir <path>          Override target directory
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

case "$TARGET" in
  opencode)
    DEST="${TARGET_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
    ;;
  agents)
    DEST="${TARGET_DIR:-$HOME/.agents/skills}"
    ;;
  project)
    if [[ -z "$TARGET_DIR" ]]; then
      echo "Error: --target project requires a project directory" >&2
      exit 1
    fi
    DEST="$TARGET_DIR"
    ;;
  *)
    echo "Error: --target must be one of: opencode, agents, project" >&2
    usage >&2
    exit 1
    ;;
esac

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

if [[ "$UNINSTALL" -eq 1 ]]; then
  echo "Uninstalling ODF v2 from target '$TARGET' ($DEST)..."
  case "$TARGET" in
    opencode)
      uninstall_opencode_bundle "$DEST"
      ;;
    agents)
      for skill in "${SKILLS[@]}"; do
        remove_path "$DEST/$skill"
      done
      ;;
    project)
      uninstall_opencode_bundle "$DEST/.opencode"
      for skill in "${SKILLS[@]}"; do
        remove_path "$DEST/.agents/skills/$skill"
      done
      ;;
  esac
  echo "Uninstall complete."
  exit 0
fi

echo "Installing ODF v2 for target '$TARGET' ($DEST)..."
case "$TARGET" in
  opencode)
    install_opencode_bundle "$DEST"
    ;;
  agents)
    for skill in "${SKILLS[@]}"; do
      install_skill "$skill" "$DEST"
    done
    ;;
  project)
    install_opencode_bundle "$DEST/.opencode"
    for skill in "${SKILLS[@]}"; do
      install_skill "$skill" "$DEST/.agents/skills"
    done
    ;;
esac
echo "Install complete (${#SKILLS[@]} skills)."
