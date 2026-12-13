#!/usr/bin/env bash
# Builds the independent reference pairing engine (bbpPairings, Apache-2.0) at the pinned commit into .reference/bbp.
# It is NOT part of the product: it is only used to generate and check reference data for the Swiss module (blueprint 36.4).
set -euo pipefail
PIN=8f9e3c5ffdc4d7a08a33d31c6fb49b4e7acef4d5
mkdir -p .reference && cd .reference
[ -d bbp ] || git clone https://github.com/BieremaBoyzProgramming/bbpPairings.git bbp
cd bbp && git fetch --quiet origin && git checkout --quiet $PIN && make -j4 >/dev/null
echo "built $(pwd)/bbpPairings.exe at $PIN"
