# Rubik's Cube Solver — make.fun

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-7C3AED)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![practice score](https://img.shields.io/badge/practice%20score-663744-brightgreen)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![node 22](https://img.shields.io/badge/node-22-green)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A two-phase (Kociemba) Rubik's Cube solver for the make.fun bounty
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
(`rubiks-cube-solver-01-run-20261206`, $150, 50 paid places).
One program, `main.ts` (Node 22, stdlib only), answers all 10 instances of a
set in one run, writing `/output/<id>/solution.txt` for each.

## Method

Written from scratch in a single file — cubie model (corner/edge perm and
orientation), no lookup data shipped, all pruning tables built at runtime by
BFS:

- **Phase 1** — IDA* drives the cube into the subgroup G1 (all corners and
  edges oriented, UD-slice edges in the slice), guided by pruning tables for
  twist (2,187), flip × slice (2,048 × 495) and twist × slice (2,187 × 495).
  Note the slice coordinate's solved value is 494, not 0.
- **Phase 2** — IDA* inside G1 (moves U, U2, U', D, D2, D', R2, L2, F2, B2),
  guided by corner-perm × slice-perm (40,320 × 24) and UD-edge-perm (40,320)
  tables.
- At each phase-1 depth, every G1 state reached is collected, ranked by its
  phase-2 heuristic, and the most promising are finished first. Same-face
  moves are skipped and opposite-face moves are kept in one canonical order
  (U before D, R before L, F before B) since opposite faces commute.
- **Deterministic**: every budget is a node count, never the wall clock — the
  program never reads the time, the environment, or any randomness, so two
  executions write byte-identical outputs.

Final tuning (revised 7 Dec — see below): `NODE_CAP=30M` nodes/cube,
`P1_DEPTH_CAP=15M`, `P2_DEPTH_CAP=15M`, `STATES_CAP=80000`,
`CAND_CAP=30000`, `TRIES=12000`, `P2_NODES=120000` per phase-2 depth
attempt, `P2_MAX=20`, `P1_MAX=12`.

## Practice results (kit practice set, `grade-local --driver process`)

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 16 | 20 | 712,000 |
| i002 | 14 | 20 | 592,000 |
| i003 | 15 | 20 | 650,000 |
| i004 | 14 | 21 | 555,556 |
| i005 | 16 | 19 | 767,313 |
| i006 | 14 | 20 | 592,000 |
| i007 | 16 | 21 | 664,399 |
| i008 | 15 | 18 | 755,556 |
| i009 | 15 | 19 | 698,615 |
| i010 | 15 | 20 | 650,000 |

- **Total practice score: 663,744** (10/10 answered, passed).
- House baseline (two-phase 1.0.0) on the same set: **585,405** → margin **+78,339**.
- Runtime: 17.9–19.1 s per execution of the 60 s wall budget (~30%), two
  executions byte-identical.
- Revision note (7 Dec): the first tuning (`NODE_CAP=10M`, `TRIES=2000`,
  `P2_NODES=20000`, …) scored 632,291 while using only ~7 s of the 60 s
  wall and 3.7–6.3M of the 10M node cap per cube. Raising the budgets to
  the values above improved 7 of 10 instances (i001 21→20, i003 21→20,
  i006 21→20, i007 22→21, i008 19→18, i009 20→19, i010 21→20) for +31,453
  points. A further doubling of all budgets changed nothing (identical
  move counts, 21.3 s) — diminishing returns; the remaining instances
  (i002 20, i004 21, i005 19) look stuck for this two-phase search.
- Entry size: ~18 KB (one file + LICENSE + this README), far under the 1 MiB cap.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Or grade it with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this directory> --driver process
```
