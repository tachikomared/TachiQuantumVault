#!/usr/bin/env bash
# FFI bridge for test/E2EWasm.t.sol: every key, seed and signature comes from tools/sign.mjs (wasm).
# TEST TOOLING ONLY. Prints hex so forge's vm.ffi returns raw bytes.
#
# Round 3 (C3): NO SECRET EVER APPEARS ON ANY ARGV. The test passes key REFERENCES of the form
# "role:index:budget". This script derives the seeds (derivation v2, C2) from the PUBLIC BIP-39
# test mnemonic below and hands every secret to sign.mjs as JSON on stdin (printf is a shell
# builtin, so the JSON is not visible in any process's argv).
#
#   ffi.sh key       <chainId> <factory> <statefulRef> <statelessRef|none> <budget>
#   ffi.sh sign      <chainId> <factory> <statefulRef> <statelessRef|none> <budget> <leaf> <digest>
#   ffi.sh stateless <chainId> <factory> <statefulRef> <statelessRef|none> <budget> <digest>
set -euo pipefail
cd "$(dirname "$0")/.."
# Public BIP-39 test vector mnemonic. Never use it for anything real.
TEST_MNEMONIC="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

seed_of() { # chainId factory ref
  local role index budget
  IFS=: read -r role index budget <<<"$3"
  printf '{"mnemonic":"%s","passphrase":""}' "$TEST_MNEMONIC" \
    | node tools/sign.mjs derive --chain "$1" --factory "$2" --account 0 --role "$role" --index "$index" --budget "$budget" \
    | jq -r .seed
}
secrets() { # chainId factory statefulRef statelessRef|none
  local a b
  a=$(seed_of "$1" "$2" "$3")
  if [ "$4" = none ]; then printf '{"seed":"%s"}' "$a"
  else b=$(seed_of "$1" "$2" "$4"); printf '{"seed":"%s","statelessSeed":"%s"}' "$a" "$b"; fi
}

[ $# -ge 6 ] || { echo "usage: ffi.sh key|sign|stateless <chainId> <factory> <ref> <ref2|none> <budget> ..." >&2; exit 2; }
op=$1; chain=$2; factory=$3; ref=$4; ref2=$5; budget=$6
case "$op" in
  key)
    secrets "$chain" "$factory" "$ref" "$ref2" | node tools/sign.mjs key --budget "$budget" | node tools/abi-key.mjs ;;
  sign)
    secrets "$chain" "$factory" "$ref" "$ref2" | node tools/sign.mjs sign --budget "$budget" --leaf "$7" --digest "$8" | jq -r .envelope ;;
  stateless)
    secrets "$chain" "$factory" "$ref" "$ref2" | node tools/sign.mjs stateless --budget "$budget" --digest "$7" ;;
  *) echo "usage: ffi.sh key|sign|stateless ..." >&2; exit 2 ;;
esac
