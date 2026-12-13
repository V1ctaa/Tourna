# Swiss reference corpus (independent oracle data)

57 tournaments (4 to 40 players, odd and even fields, byes, forfeits, 2 to 7 rounds) in TRF format.
**Every round was paired by bbpPairings**, an independent open-source Swiss engine (Apache-2.0), not by this project's code.

- Engine: https://github.com/BieremaBoyzProgramming/bbpPairings, pinned to commit `8f9e3c5ffdc4d7a08a33d31c6fb49b4e7acef4d5`
- Rules it claims to implement: FIDE Dutch system, 2025 text applied from 1 February 2026 (FIDE Handbook C.04.3)
- Regenerate: `scripts/reference/build-bbp.sh` then `scripts/reference/gen-swiss-corpus.sh` (needs g++ and make)
- `manifest.tsv`: file, players, rounds requested, random seed. Files are only LF-normalised (the tool writes CR line ends).
- The generated files are data produced by running the tool; the tool's source is not copied into this repository.

## Status
- Coherence of the data is machine-checked (`backend/competition-engine/test/trf-corpus.test.ts`).
- **FIDE endorsement of this engine version is not verified**, and conformance to the 2026 text is not independently confirmed.
  A second independent engine (for example JaVaFo) should be added before claiming FIDE conformance.
- The project's own Swiss pairing module is **not built yet**. It must reproduce these pairings and colours round by round.
