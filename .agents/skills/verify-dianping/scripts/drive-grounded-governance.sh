#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
require_command node
resolve_run_dir "${1:-}"
load_metadata
on_exit() { local code=$?; record_exit driveGroundedGovernance "$code"; }
trap on_exit EXIT
node "$SCRIPT_DIR/drive-grounded-governance.mjs" "$RUN_DIR"
