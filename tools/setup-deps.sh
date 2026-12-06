#!/usr/bin/env bash
# Fetch pinned dependencies into lib/ without git (the build sandbox had no git).
# In a normal checkout use `git submodule update --init --recursive` instead; .gitmodules
# pins the same revisions. Requires curl and node (uses the npm `tar` package if no system tar).
set -euo pipefail
cd "$(dirname "$0")/.."
HS_REV=0b8a74bc63e727bc2fdbb492c94879a6b3b5f8b8
FS_REV=620536fa5277db4e3fd46772d5cbc1ea0696fb43   # forge-std v1.16.1, as pinned by hashsigs-solidity foundry.lock
OZ_REV=c64a1edb67b6e3f4a15cca8909c9482ad33a02b0   # openzeppelin-contracts commit tagged v5.4.0
fetch() { # url dest
  local tmp; tmp=$(mktemp)
  curl -sSL -m 120 -o "$tmp" "$1"
  mkdir -p "$2"
  if command -v tar >/dev/null 2>&1; then tar -xzf "$tmp" -C "$2" --strip-components=1
  else node -e "import('tar').then(t=>t.x({file:process.argv[1],cwd:process.argv[2],strip:1}))" "$tmp" "$2"; sleep 1; fi
  rm -f "$tmp"
}
[ -f lib/hashsigs-solidity/contracts/SHRINCS.sol ] || fetch https://codeload.github.com/QuipNetwork/hashsigs-solidity/tar.gz/$HS_REV lib/hashsigs-solidity
[ -f lib/forge-std/src/Test.sol ] || fetch https://codeload.github.com/foundry-rs/forge-std/tar.gz/$FS_REV lib/forge-std
[ -f lib/hashsigs-solidity/lib/forge-std/src/Test.sol ] || { mkdir -p lib/hashsigs-solidity/lib; cp -r lib/forge-std lib/hashsigs-solidity/lib/forge-std; }
[ -f lib/openzeppelin-contracts/contracts/proxy/Clones.sol ] || fetch https://codeload.github.com/OpenZeppelin/openzeppelin-contracts/tar.gz/$OZ_REV lib/openzeppelin-contracts
echo "deps ok: hashsigs-solidity@$HS_REV forge-std@$FS_REV openzeppelin-contracts@$OZ_REV"
