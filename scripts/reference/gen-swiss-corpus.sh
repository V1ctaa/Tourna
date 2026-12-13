#!/usr/bin/env bash
# Regenerates tests/reference/swiss/*.trf with the pinned bbpPairings build. Every round of every file was paired by bbpPairings
# (FIDE Dutch system, 2025 rules applied from 1 Feb 2026), given the results of the previous rounds. Files are LF-normalised only.
set -euo pipefail
BBP=${BBP:-.reference/bbp/bbpPairings.exe}
OUT=tests/reference/swiss; mkdir -p "$OUT"; rm -f "$OUT"/*.trf
TMP=$(mktemp -d); n=0
: > "$OUT/manifest.tsv"
# players, rounds, seed: odd and even sizes, short and long tournaments
for players in 4 5 6 7 8 9 10 11 12 13 14 15 16 17 20 21 24 25 30 31 40; do
  for rounds in 3 5 7; do
    [ $((rounds)) -ge $((players)) ] && continue
    seed=$((players * 100 + rounds))
    printf 'PlayersNumber=%s\nRoundsNumber=%s\n' "$players" "$rounds" > "$TMP/c.cfg"
    f="swiss_p${players}_r${rounds}_s${seed}.trf"
    "$BBP" --dutch -g "$TMP/c.cfg" -o "$TMP/o.trf" -s "$seed"
    tr '\r' '\n' < "$TMP/o.trf" > "$OUT/$f"
    printf '%s\t%s\t%s\t%s\n' "$f" "$players" "$rounds" "$seed" >> "$OUT/manifest.tsv"; n=$((n+1))
  done
done
echo "generated $n tournaments"
