#!/usr/bin/env bash

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_command docker
require_command jq
resolve_run_dir "${1:-}"
load_metadata

on_exit() {
  local code=$?
  record_exit cleanup "$code"
}
trap on_exit EXIT

compose --profile web down --volumes --remove-orphans
remaining_containers="$(project_container_count)"
remaining_volumes="$(project_volume_count)"
remaining_networks="$(project_network_count)"
[[ "$remaining_containers" = '0' ]] || fail "cleanup left $remaining_containers project containers"
[[ "$remaining_volumes" = '0' ]] || fail "cleanup left $remaining_volumes project volumes"
[[ "$remaining_networks" = '0' ]] || fail "cleanup left $remaining_networks project networks"
[[ -d "$RUN_DIR" ]] || fail "cleanup removed the evidence directory"

required_evidence=(
  run-metadata.json
  launch.txt
  doctor.json
  http-transcripts.json
  db-side-effects.txt
  redis-side-effects.txt
  rabbitmq-side-effects.json
  java-observed-logs.txt
  drive-summary.txt
  ai-http-transcripts.json
  ai-sse-transcript.txt
  ai-postgres-side-effects.txt
  ai-rabbit-side-effects.json
  ai-service-observed-logs.txt
  ai-drive-summary.txt
  mcp-tools.json
  mcp-user-tool-call.json
  mcp-write-hitl-block.json
  exit-codes.json
)
missing=()
for file in "${required_evidence[@]}"; do
  [[ -f "$RUN_DIR/$file" ]] || missing+=("$file")
done
if [[ -f "$RUN_DIR/drive-summary.txt" ]] && ! grep -qx 'status=passed' "$RUN_DIR/drive-summary.txt"; then
  missing+=("drive-summary.txt(status!=passed)")
fi
if [[ -f "$RUN_DIR/ai-drive-summary.txt" ]] && ! grep -qx 'status=passed' "$RUN_DIR/ai-drive-summary.txt"; then
  missing+=("ai-drive-summary.txt(status!=passed)")
fi
if ! jq -e '[.checks.launch.exitCode, .checks.doctor.exitCode, .checks.driveJavaBaseline.exitCode, .checks.driveAiKernel.exitCode] | all(. == 0)' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
  missing+=("exit-codes.json(required phase failed or missing)")
fi
if [[ -f "$RUN_DIR/fast-scenes-evidence.json" ]]; then
  if ! jq -e '.status == "passed" and .latency.allUnderThreshold == true and .bitmap.before == "0" and .bitmap.after == "1" and .streak.repeatedDayCount == 1' "$RUN_DIR/fast-scenes-evidence.json" >/dev/null 2>&1 || \
      ! jq -e '.checks.driveFastScenes.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
    missing+=("fast-scenes-evidence.json(scene proof failed or incomplete)")
  fi
fi
if [[ -f "$RUN_DIR/transaction-social-evidence.json" ]] || jq -e '.checks | has("driveTransactionSocial")' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
  if ! jq -e '.status == "passed" and .purchase.mysqlOrders == 1 and .purchase.stockAfter == (.purchase.stockBefore - 1) and .review.blogsAfter == (.review.blogsBefore + 1) and .foreignOrder.verifiedPurchase == false' "$RUN_DIR/transaction-social-evidence.json" >/dev/null 2>&1 || \
      ! jq -e '.checks.driveTransactionSocial.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
    missing+=("transaction-social-evidence.json(scene proof failed or incomplete)")
  fi
fi
if [[ -f "$RUN_DIR/grounded-governance-evidence.json" ]] || jq -e '.checks | has("driveGroundedGovernance")' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
  if ! jq -e '.status == "passed" and (.comments | length) == 2 and all(.comments[]; .duplicateNoExtraSteps == true) and .consolidation.status == "completed" and .commentLatency.allUnderThreshold == true' "$RUN_DIR/grounded-governance-evidence.json" >/dev/null 2>&1 || \
      ! jq -e '.checks.driveGroundedGovernance.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
    missing+=("grounded-governance-evidence.json(scene proof failed or incomplete)")
  fi
fi
if [[ -f "$RUN_DIR/uncertain-purchase-evidence.json" ]] || jq -e '.checks | has("driveUncertainPurchase")' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
  if ! jq -e '.status == "passed" and .decision.proposalStatus == "effect_may_have_completed" and .mysqlOrders == 1 and .stockAfter == (.stockBefore - 1) and .proxy.droppedResponses == 1 and .reconciliation.status == "confirmed" and .repeatedApprovalStatus == 409' "$RUN_DIR/uncertain-purchase-evidence.json" >/dev/null 2>&1 || \
      ! jq -e '.checks.driveUncertainPurchase.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
    missing+=("uncertain-purchase-evidence.json(fault proof failed or incomplete)")
  fi
fi
if [[ -f "$RUN_DIR/merchant-evidence.json" ]] || jq -e '.checks | has("driveMerchantWorkbench")' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
  if ! jq -e '.status == "passed" and .unauthorized.zeroWrites == true and .risk.zeroProposals == true and .overstock.errorCode == "stock_exceeds_cap" and .rejected.zeroWrites == true and (.publication.tasks | length) == 4 and all(.publication.tasks[]; .status == "completed") and .publication.repeatedApprovalHttpStatus == 409 and .purchase.mysqlOrders == 1 and .purchase.mysqlStock == .purchase.redisStock' "$RUN_DIR/merchant-evidence.json" >/dev/null 2>&1 || \
      ! jq -e '.checks.driveMerchantWorkbench.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null 2>&1; then
    missing+=("merchant-evidence.json(scene proof failed or incomplete)")
  fi
fi
if [[ -f "$RUN_DIR/feed-pagination-evidence.json" ]] && ! jq -e '.status == "passed"' "$RUN_DIR/feed-pagination-evidence.json" >/dev/null 2>&1; then
  missing+=("feed-pagination-evidence.json(scene proof failed or incomplete)")
fi
if ! jq -e '.crashLeaseReclaim.method == "targeted_postgres_barrier_then_sigkill_and_broker_redelivery" and .crashLeaseReclaim.replacementClaim.tokenReplaced == true and .crashLeaseReclaim.staleClaimantUpdate.code == "event_claim_lost"' "$RUN_DIR/ai-rabbit-side-effects.json" >/dev/null 2>&1; then
  missing+=("ai-rabbit-side-effects.json(current crash proof missing)")
fi

evidence_count="$(find "$RUN_DIR" -maxdepth 1 -type f | wc -l | tr -d ' ')"
evidence_complete=true
[[ "${#missing[@]}" = '0' ]] || evidence_complete=false

{
  printf 'cleaned_at_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'docker_context=%s\n' "$DOCKER_CONTEXT"
  printf 'compose_project=%s\n' "$COMPOSE_PROJECT"
  printf 'remaining_project_containers=%s\n' "$remaining_containers"
  printf 'remaining_project_volumes=%s\n' "$remaining_volumes"
  printf 'remaining_project_networks=%s\n' "$remaining_networks"
  printf 'evidence_directory=%s\n' "$RUN_DIR"
  printf 'evidence_files_after_cleanup=%s\n' "$evidence_count"
  printf 'evidence_complete=%s\n' "$evidence_complete"
  if [[ "${#missing[@]}" -gt 0 ]]; then
    printf 'missing_evidence=%s\n' "${missing[*]}"
  fi
} > "$RUN_DIR/cleanup.txt"

[[ "$evidence_complete" = 'true' ]] || fail "cleanup succeeded, but the run was incomplete; missing evidence: ${missing[*]}"
record_exit cleanup 0
jq -e '.checks.cleanup.exitCode == 0' "$RUN_DIR/exit-codes.json" >/dev/null
trap - EXIT
printf '%s\n' "$RUN_DIR"
