# Rubik's Cube Solver

A from-scratch Kociemba two-phase solver for 3x3x3 cubes, written in
TypeScript with no dependencies. Run with Node 22:

```
node /bot/main.ts
```

## How it works

The solver reads one `cube.txt` per instance from `MAKEFUN_INPUT_DIR`
(default `/input`) and writes one `solution.txt` per instance to
`MAKEFUN_OUTPUT_DIR` (default `/output`).

A cube is a 54-letter Kociemba facelet string in U, R, F, D, L, B order.
A solution is a space-separated move string in half-turn metric
(`U`, `U2`, `U'` each count as one move).

The search is a two-phase Kociemba solver built on a cubie model:

- Cubie-level cube (corner/edge permutation and orientation) with the
  six face turns derived as move transforms.
- Coordinates: corner twist (3^7), edge flip (2^11), UD-slice edges
  (C(12,4)), corner permutation (8!), UD-edge permutation (8!) and
  slice-edge permutation (4!).
- Pruning tables built once by breadth-first search: phase 1 uses
  (slice, twist) and (slice, flip); phase 2 uses (corner perm, slice
  perm) and (edge perm, slice perm). Both are exact distances in their
  coordinate pair, so they are admissible heuristics.
- Phase 1 is an IDA* search for paths into the subgroup G1 (all corners
  and edges oriented, slice edges in the middle layer). Several phase-1
  solutions are collected per depth, across shuffled move orders.
- Phase 2 is an optimal IDA* search inside G1 (moves U, U2, U', D, D2,
  D', R2, L2, F2, B2). The shortest total is kept, and the search stops
  early once a solution of 14 moves or fewer is found, which always
  scores the full 1,000 points on these instances (par is at least 14).
- The search is bounded only by a node budget, so the whole run fits
  comfortably inside the 60-second limit, and it is fully deterministic:
  move-order shuffles are seeded by a hash of the cube itself, so two
  runs write byte-identical outputs.

## Results on the practice set

All 10 practice cubes solved, 19-21 moves each, total score
645,360 / 1,000,000 (mean 645.4 points), above the house two-phase
baseline of 585,405. Runtime about 30 seconds for the full set of 10.

## Files

- `main.ts` — the solver (entry point).
- `LICENSE` — MIT, same as the starter.
