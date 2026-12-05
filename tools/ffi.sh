#!/usr/bin/env bash
# FFI bridge for test/E2EWasm.t.sol: every key, seed and signature comes from tools/sign.mjs (wasm).
# TEST TOOLING ONLY. Prints hex so forge's vm.ffi returns raw bytes. No cast dependency.
set -euo pipefail
cd "$(dirname "$0")/.."
case "$1" in
  seed) # master chainId factory role index
    node tools/sign.mjs derive --master "$2" --chain "$3" --factory "$4" --account 0 --role "$5" --index "$6" | jq -r .seed ;;
  key) # seed statelessSeed|none budget
    if [ "$3" = none ]; then K=$(node tools/sign.mjs key --seed "$2" --budget "$4")
    else K=$(node tools/sign.mjs key --seed "$2" --stateless-seed "$3" --budget "$4"); fi
    printf '%s' "$K" | node tools/abi-key.mjs ;;
  sign) # seed statelessSeed budget leaf digest
    node tools/sign.mjs sign --seed "$2" --stateless-seed "$3" --budget "$4" --leaf "$5" --digest "$6" | jq -r .envelope ;;
  stateless) # seed statelessSeed budget digest
    node tools/sign.mjs stateless --seed "$2" --stateless-seed "$3" --budget "$4" --digest "$5" ;;
  *) echo "usage: ffi.sh seed|key|sign|stateless" >&2; exit 2 ;;
esac
