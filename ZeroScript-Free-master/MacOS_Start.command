#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# MacOS_Start.command
# ---------------------------------------------------------------------------
#  Self-contained macOS/Linux launcher for the ZeroScript bridge.
#  Double-clickable in Finder (that is why it is a .command, not a .sh: a .sh
#  opens in an editor instead of running). It has NO dependency on start.py -
#  it finds Python, ensures the one required library is installed, frees a
#  previous bridge still holding the port, then runs bridge.py itself.
#  The Windows equivalent is start.bat.
# ---------------------------------------------------------------------------
set -u

# Run from the folder this script lives in, so bridge.py is found regardless of
# where Finder launched it from.
cd "$(dirname "$0")" || exit 1

BRIDGE_PORT="${ZS_BRIDGE_PORT:-17613}"
LOG_DIR="logs"
LOG_FILE="$LOG_DIR/start.log"
mkdir -p "$LOG_DIR" 2>/dev/null

log() {
    # Best-effort append; never abort the launch if logging fails.
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>"$LOG_FILE" 2>/dev/null || true
}

pause_and_exit() {
    # A double-clicked .command opens a fresh Terminal window; without this the
    # window closes instantly and any error scrolls away unread.
    echo
    read -n 1 -s -r -p "Press any key to close this window..."
    echo
    exit "${1:-0}"
}

echo
echo "  === ZeroScript Bridge ==="
echo
log "===== MacOS_Start.command launched ====="

# --- 0. bridge.py must be next to us ---------------------------------------
# If the user ran this out of a half-extracted download, bridge.py is missing
# and Python would fail with a confusing error. Say the real thing instead.
if [ ! -f "bridge.py" ]; then
    echo "  ERROR: bridge.py was not found next to this launcher."
    echo "  Extract the WHOLE download, then run MacOS_Start.command from that folder."
    log "FATAL: bridge.py missing next to launcher."
    pause_and_exit 1
fi

# --- 1. Find a usable Python (3.9+ with a working pip) ----------------------
echo "  [1/3] Looking for Python 3.9+..."
PY=""
py_ok() {
    command -v "$1" >/dev/null 2>&1 || return 1
    "$1" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1
}
for cand in python3 python; do
    if py_ok "$cand"; then
        PY="$cand"
        break
    fi
done

if [ -z "$PY" ]; then
    echo "  ERROR: Python 3.9 or newer was not found."
    echo "  Install it from https://www.python.org/downloads/ then run this again."
    echo "  (On macOS you can also run:  xcode-select --install)"
    log "FATAL: no Python 3.9+ found."
    pause_and_exit 1
fi
PY_VER="$("$PY" --version 2>&1)"
echo "        Found: $PY ($PY_VER)"
log "Python found: $PY ($PY_VER)"

# --- 2. Ensure the websockets library is installed --------------------------
echo "  [2/3] Checking websockets library..."
if ! "$PY" -c "import websockets" >/dev/null 2>&1; then
    echo "        Installing websockets - first time only..."
    log "websockets missing, installing via pip --user."
    if ! "$PY" -m pip install --user websockets >/dev/null 2>&1; then
        # Newer macOS Pythons (Homebrew / python.org) mark the environment as
        # externally managed (PEP 668) and refuse --user. Retry allowing it,
        # since this is the user's own machine and a single small pure-Python
        # dependency, not a system package.
        log "pip --user failed; retrying with --break-system-packages."
        "$PY" -m pip install --user --break-system-packages websockets >/dev/null 2>&1 || true
    fi
    if ! "$PY" -c "import websockets" >/dev/null 2>&1; then
        echo
        echo "  ERROR: could not install the 'websockets' library automatically."
        echo "  Install it yourself, then run this again:"
        echo "      $PY -m pip install --user websockets"
        log "FATAL: websockets install failed."
        pause_and_exit 1
    fi
fi
echo "        OK"
log "websockets library OK."

# --- 3. Replace any previous bridge holding the port ------------------------
echo "  [3/3] Starting bridge..."
# lsof ships with macOS and most Linux distros. A previous bridge left running
# (e.g. this launcher double-clicked twice) would keep the port bound and the
# new instance would fail to bind - free it first. ONLY kill a process that is
# PROVABLY another bridge.py (via its command line) - an unrelated app that
# happens to sit on the port must never be killed by this launcher.
OLD_PIDS=""
if command -v lsof >/dev/null 2>&1; then
    OLD_PIDS="$(lsof -ti "tcp:$BRIDGE_PORT" -s TCP:LISTEN 2>/dev/null || true)"
elif command -v ss >/dev/null 2>&1; then
    # Linux without lsof: ss -ltnp prints users:(("python3",pid=123,fd=3)).
    # pid visible only for processes this user may inspect - exactly our case.
    OLD_PIDS="$(ss -ltnpH "sport = :$BRIDGE_PORT" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u)"
fi
if [ -n "$OLD_PIDS" ]; then
    for OLD_PID in $OLD_PIDS; do
        CMDLINE="$(ps -p "$OLD_PID" -o command= 2>/dev/null || true)"
        case "$CMDLINE" in
            *bridge.py*)
                echo "        A previous bridge (pid $OLD_PID) is on port $BRIDGE_PORT. Replacing it..."
                log "Killing previous bridge pid $OLD_PID on port $BRIDGE_PORT."
                kill -TERM "$OLD_PID" 2>/dev/null || true
                ;;
            *)
                echo "        WARNING: port $BRIDGE_PORT is held by an unrelated process (pid $OLD_PID)."
                echo "        Not killing it. If the bridge cannot bind, set a different port first:"
                echo "            ZS_BRIDGE_PORT=17614 $0"
                log "WARNING: port $BRIDGE_PORT held by unrelated pid $OLD_PID ($CMDLINE); not killing."
                ;;
        esac
    done
    sleep 1
    # If a previous bridge ignored TERM, force it so the rebind below cannot fail.
    for OLD_PID in $OLD_PIDS; do
        if kill -0 "$OLD_PID" 2>/dev/null; then
            CMDLINE="$(ps -p "$OLD_PID" -o command= 2>/dev/null || true)"
            case "$CMDLINE" in
                *bridge.py*)
                    kill -9 "$OLD_PID" 2>/dev/null || true
                    ;;
            esac
        fi
    done
fi

echo
echo "  ############################################################"
echo "  ##   KEEP THIS WINDOW OPEN - DO NOT CLOSE IT              ##"
echo "  ##   ZeroScript stops working if you close it. Just       ##"
echo "  ##   minimize this window and leave it running.           ##"
echo "  ############################################################"
echo
log "Launching bridge.py with $PY"

"$PY" bridge.py
BRIDGE_EXIT=$?
log "bridge.py exited with code $BRIDGE_EXIT"

echo
if [ "$BRIDGE_EXIT" -ne 0 ]; then
    echo "  Bridge stopped with ERROR code $BRIDGE_EXIT - scroll up for the Python"
    echo "  error and include this whole window in any bug report (logs/start.log)."
else
    echo "  Bridge stopped normally."
fi
pause_and_exit "$BRIDGE_EXIT"
