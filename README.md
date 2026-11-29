# rubiks-cube-solver-01-run-20261129-v1

[![make.fun · rubiks-cube-solver-01](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/aurorabelle788/rubiks-cube-solver-01-run-20261129-v1/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/aurorabelle788/rubiks-cube-solver-01-run-20261129-v1/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for make.fun's ["Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) bounty. One run of `node main.ts` answers all 10 cubes of a set, each as short as it can find in the half-turn metric, well inside the 60-second wall.

## How it works

`main.ts` is a from-scratch implementation of Herbert Kociemba's two-phase algorithm, in pure Node stdlib (no dependencies, no network, no randomness, no clock — the search is budgeted in nodes, so two runs write identical bytes):

- **Cubie model** with the competition's own move definitions and facelet layout (Kociemba order U, R, F, D, L, B).
- **Coordinates** with my own combinatorial ranking: corner twist (2187), edge flip (2048), UD-slice edges (11880), corners URF–DLF (20160), edges UR–DF (20160), edges UR–UL / UB–DF (1320 each), slice permutation (24), corner parity.
- **Pruning tables** built at startup by breadth-first search: (flip, slice) and (twist, slice) for phase 1; (edge6, slice-perm, parity) and (corner6, slice-perm, parity) for phase 2.
- **Search**: iterative-deepening phase 1 to the subgroup ⟨U, D, R2, F2, L2, B2⟩, enumerating subgroup states and running a phase-2 search on each, keeping the shortest solution found — unlike the house baseline, which stops at its first solution.
- **Orientations**: each cube is tried in all 24 whole-cube orientations (a different U/D axis changes what the two-phase search finds first) with an equal slice of the cube's node budget, and the shortest solution over all orientations wins. A fixed node budget per cube (leftover flows to later cubes) keeps the whole set inside the wall.

## Practice-set results

Graded with the kit's own scorer on the practice set (par 14–16, baseline = make.fun's two-phase 1.0.0):

| | Score (of 1,000,000) | Solution lengths |
|---|---|---|
| House baseline | 564,967 | 21, 22, 22, 22, 22, 22, 22, 22, 22, 21 |
| This entry | **684,838** | 16, 19, 20, 20, 17, 20, 20, 19, 20, 20 |

Runtime on the practice set: ~20 s wall (tables ~1.6 s + search), deterministic across runs.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt` for every instance. Locally, point it at the kit's practice set:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Files

- `main.ts` — the whole solver (entrypoint).
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim file naming the payout wallet.

---

<sub>Entered on [make.fun](https://make.fun/?ref=azvv97zj&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
