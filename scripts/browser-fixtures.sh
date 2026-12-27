#!/usr/bin/env bash
# Supplemental nightly cases that need isolated Demo House fixtures.
set -euo pipefail
unset SUPERVISOR_TOKEN HA_URL HA_TOKEN OPENAI_API_KEY ANTHROPIC_API_KEY JEV_API_KEY NODE_OPTIONS TAXIS_ALLOW_QUEUE_TEST

logs="${TAXIS_SCREENSHOT_DIR:?}/fixture-logs"
mkdir -p "$logs"
mock_pid=
app_pid=
failures=0

stop_pair() {
  local pid
  for pid in "$app_pid" "$mock_pid"; do
    if [[ -n "$pid" ]]; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  mock_pid=
  app_pid=
}
trap stop_pair EXIT

start_pair() {
  local name=$1 mock_port=$2 app_port=$3 observation=$4 tmp
  tmp=$(mktemp -d "${RUNNER_TEMP:?}/taxis-$name-XXXXXX") || return 1
  export MOCK_HA_MOTION_OBSERVATION="$observation"
  export TAXIS_QA_OBSERVATION="$observation"
  export TAXIS_TEST_URL="http://127.0.0.1:$app_port"

  MOCK_HA_HOST=127.0.0.1 MOCK_HA_PORT="$mock_port" node --import tsx scripts/mock-ha.ts > "$logs/$name-mock.log" 2>&1 &
  mock_pid=$!
  HOST=127.0.0.1 PORT="$app_port" TAXIS_DATA_DIR="$tmp/data" TAXIS_MOCK_WRITES="${writes:-0}" \
    HA_URL="http://127.0.0.1:$mock_port" HA_TOKEN=mock node dist/server.js > "$logs/$name-taxis.log" 2>&1 &
  app_pid=$!

  for _ in {1..30}; do
    if ! kill -0 "$mock_pid" "$app_pid" 2>/dev/null; then break; fi
    if curl --noproxy '*' -fsS --max-time 2 "$TAXIS_TEST_URL/api/hierarchy" > "$tmp/hierarchy.json" 2>/dev/null &&
      python -c 'import json, sys; data = json.load(sys.stdin); assert data["ok"] and data["hierarchy"]["home"]["name"] == "Demo House"' < "$tmp/hierarchy.json"; then
      return 0
    fi
    sleep 1
  done
  printf '%s fixture failed readiness\n' "$name" >&2
  return 1
}

run_case() {
  local script=$1 method=$2 log="$logs/${1##*/}.log"
  if ! python "$script" "$method" 2>&1 | tee "$log" ||
    ! grep -q '^Ran 1 test in ' "$log" || ! grep -qx 'OK' "$log"; then
    printf 'Failed or skipped required case: %s\n' "$method" >&2
    failures=1
  fi
}

if start_pair recorder 8125 8100 1; then
  run_case scripts/floor-plan-link-history-browser.py FloorPlanLinkHistory.test_demo_history_status_and_room_jump
  run_case scripts/floor-plan-room-walkthrough-browser.py FloorPlanRoomWalkthrough.test_demo_recorder_returns_changed_steady_gaps_and_empty_channels
  run_case scripts/helper-observation-browser.py HelperObservationRegression.test_mobile_history_is_on_demand_and_uses_the_selected_local_start
  run_case scripts/motion-light-browser.py MotionLightBrowser.test_opt_in_demo_uses_real_recorder_path
  run_case scripts/room-occupancy-browser.py RoomOccupancyBrowser.test_hallway_comparison_uses_the_demo_recorder_endpoint
else
  failures=1
fi
stop_pair

if start_pair queue 8126 8101 0; then
  export TAXIS_ALLOW_QUEUE_TEST=1
  run_case scripts/browser-regression.py DesktopRegression.test_area_types_queue_native_labels
else
  failures=1
fi
stop_pair

# The control panel presses controls, so this fake house takes writes.
export MOCK_HA_CONTROL=1
if writes=1 start_pair control 8127 8102 0; then
  log="$logs/control-browser.py.log"
  if ! python scripts/control-browser.py 2>&1 | tee "$log" || ! grep -qx 'OK' "$log"; then
    printf 'Failed or skipped required case: control-browser\n' >&2
    failures=1
  fi
else
  failures=1
fi
exit "$failures"
