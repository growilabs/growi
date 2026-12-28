# shellcheck shell=bash
# Sourced by postCreateCommand.sh (not executed directly).
#
# run_step <title> <command> [args...]
#   Runs one setup step with its output captured, so the console shows one line per
#   step while a failure is never hidden: the step's exit code is returned (the caller's
#   `set -e` then aborts), and the tail of its output is printed to stderr.
#
# RUN_STEP_SPINNER: auto (default: spinner only on an interactive terminal), 1, or 0.

_RUN_STEP_FRAMES=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
_RUN_STEP_TAIL_LINES=30

_run_step_use_spinner() {
  case "${RUN_STEP_SPINNER:-auto}" in
    1) return 0 ;;
    0) return 1 ;;
    *) [ -t 1 ] && [ "${TERM:-dumb}" != "dumb" ] ;;
  esac
}

run_step() {
  local title="$1"
  shift
  local log rc=0 spinner=0
  log="$(mktemp)"
  _run_step_use_spinner && spinner=1

  if [ "$spinner" -eq 1 ]; then
    "$@" >"$log" 2>&1 &
    local pid=$! i=0
    # Async jobs ignore SIGINT in a non-interactive shell, so without this a Ctrl-C
    # would abandon the step running unattended in the background.
    trap 'kill "$pid" 2>/dev/null; exit 130' INT TERM
    while kill -0 "$pid" 2>/dev/null; do
      printf '\r%s %s' "${_RUN_STEP_FRAMES[i % ${#_RUN_STEP_FRAMES[@]}]}" "$title"
      i=$((i + 1))
      sleep 0.1
    done
    wait "$pid" || rc=$?
    trap - INT TERM
    printf '\r\033[K'
  else
    printf '==> %s ... ' "$title"
    "$@" >"$log" 2>&1 || rc=$?
  fi

  if [ "$rc" -eq 0 ]; then
    if [ "$spinner" -eq 1 ]; then printf '✔ %s\n' "$title"; else echo "done"; fi
    rm -f "$log"
    return 0
  fi

  if [ "$spinner" -eq 1 ]; then printf '✖ %s (exit %s)\n' "$title" "$rc"; else echo "FAILED (exit ${rc})"; fi
  {
    echo "---- last ${_RUN_STEP_TAIL_LINES} lines of the output of: ${title} ----"
    tail -n "$_RUN_STEP_TAIL_LINES" "$log"
    echo "---- full log: ${log} ----"
  } >&2
  return "$rc"
}
