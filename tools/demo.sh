#!/bin/sh
# Offline demo runner: starts a throwaway local anvil (127.0.0.1, free port, chain id 31337),
# runs tools/demo-local.mjs against it, and always stops anvil on exit.
# DEMO TOOLING ONLY: public test phrase, local chain, nothing real is moved.
#   sh tools/demo.sh          (from the repository root, or from anywhere)
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
cd "$ROOT" || exit 1

if ! command -v anvil >/dev/null 2>&1; then
  echo "error: 'anvil' not found on PATH. Install Foundry (https://book.getfoundry.sh) or add its bin directory to PATH." >&2
  exit 127
fi
if ! command -v node >/dev/null 2>&1; then
  echo "error: 'node' not found on PATH. Install Node.js 22." >&2
  exit 127
fi
if [ ! -d tools/node_modules/viem ] || [ ! -d tools/node_modules/@quip.network/hashsigs-wasm ]; then
  echo "error: tool dependencies missing. Run once (needs internet): cd tools && npm ci --ignore-scripts" >&2
  exit 1
fi

# Ask the OS for a free port on 127.0.0.1.
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});') || {
  echo "error: could not find a free port" >&2; exit 1; }
RPC="http://127.0.0.1:$PORT"
LOG=$(mktemp "${TMPDIR:-/tmp}/tqv-anvil.XXXXXX") || exit 1

ANVIL_PID=""
cleanup() {
  if [ -n "$ANVIL_PID" ]; then
    kill "$ANVIL_PID" 2>/dev/null
    wait "$ANVIL_PID" 2>/dev/null
  fi
  rm -f "$LOG"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "starting anvil on $RPC (chain id 31337, no fork)"
anvil --host 127.0.0.1 --port "$PORT" --chain-id 31337 >"$LOG" 2>&1 &
ANVIL_PID=$!

# Wait until anvil answers JSON-RPC (up to ~30 s).
i=0
until RPC="$RPC" node -e 'fetch(process.env.RPC,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"eth_chainId",params:[]})}).then(r=>r.json()).then(j=>process.exit(j.result?0:1),()=>process.exit(1))' 2>/dev/null; do
  i=$((i + 1))
  if ! kill -0 "$ANVIL_PID" 2>/dev/null; then
    echo "error: anvil exited early; its log follows" >&2
    cat "$LOG" >&2
    exit 1
  fi
  if [ "$i" -ge 150 ]; then
    echo "error: anvil did not answer on $RPC" >&2
    exit 1
  fi
  sleep 0.2
done

RPC="$RPC" node tools/demo-local.mjs
STATUS=$?
exit "$STATUS"
