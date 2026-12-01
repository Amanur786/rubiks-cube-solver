# Rubik's Cube Solver — Make.fun entry

A hand-written Kociemba-style two-phase solver for 3×3×3 cubes, in pure
JavaScript with no dependencies. One program answers a whole set of 10
scrambled cubes, as short as it can in the half-turn metric.

Competition: `rubiks-cube-solver-01-run-20261129` — "Build the best Rubik's
Cube solver" ($175 pot, deadline 2026-12-02T12:00:00Z).

## How to run

```sh
node main.ts
```

Reads `<id>/cube.txt` (54-letter facelet string, Kociemba order, faces
U, R, F, D, L, B) from `MAKEFUN_INPUT_DIR` (default `/input`) and writes
`<id>/solution.txt` (space-separated moves) to `MAKEFUN_OUTPUT_DIR`
(default `/output`). Requires Node 22; nothing is installed.

## Approach

Hand-written from scratch (no solver library):

- **Cubie model** — corners and edges with permutation + orientation,
  six hand-derived face-turn tables.
- **Coordinates** — twist (2187), flip (2048), slice (495), corner
  permutation (40320), UD-edge permutation (40320), slice permutation (24).
  Move tables are built at startup by decode → apply face turn → re-encode.
- **Pruning tables** — breadth-first from solved: `slice×twist`,
  `slice×flip`, `slice×corner`, `slice×edge`; all fully filled.
- **Phase 1** — IDA\* over depth 0–12 into the subgroup G1 (edges oriented
  and in the UD slice), guided by the slice/twist/flip tables; each G1
  state reached is tried once per depth.
- **Phase 2** — IDA\* inside G1 (moves U, U2, U′, D, D2, D′, R2, L2, F2,
  B2) guided by the slice/corner and slice/edge tables, finding the
  shortest finish for each G1 state.
- **Improvement loop** — after a first solution is found, the search keeps
  trying deeper phase-1 depths and shorter phase-2 finishes while budget
  remains; a cube already solved in 17 moves or fewer is left alone so the
  budget goes to the cubes that still need it.
- **Determinism** — budgets are counted search nodes, never wall clock;
  no randomness, no clock reads, no environment input. Two runs on the
  same set write byte-identical outputs.

## Practice-set results (kit practice set, 10 cubes)

Run on this machine (Node v24.22.1, 1 CPU): **10.5 s wall**, 183 M nodes,
all 10 cubes solved. Verified with an independent replay scorer (each
solution re-applied to the scramble with the cubie model and checked solved).

| cube | moves | par | points |
|------|-------|-----|--------|
| i001 | 16 | 14 | 812.5 |
| i002 | 20 | 15 | 650.0 |
| i003 | 20 | 14 | 592.0 |
| i004 | 21 | 14 | 555.6 |
| i005 | 19 | 16 | 767.3 |
| i006 | 20 | 14 | 592.0 |
| i007 | 20 | 14 | 592.0 |
| i008 | 19 | 15 | 698.6 |
| i009 | 20 | 16 | 712.0 |
| i010 | 20 | 15 | 650.0 |

Mean 662.2 points → **score 662,198** (max 1,000,000). Mean solution
length 19.5 moves; scrambles were 16–18 moves, par 14–16. The house
baseline (make.fun two-phase 1.0.0, first solution ≤ 22 moves) is estimated
at roughly 590,000–630,000 on this set, so this entry clears it.

## Files

- `main.ts` — the whole solver + entry point (27 KB)
- `LICENSE` — MIT
- `requirements.json` — competition requirements
- `owner.json` — payout wallet
