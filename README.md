# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/hikambanjir-netizen/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/hikambanjir-netizen/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Kociemba two-phase Rubik's Cube solver in a single TypeScript file, for the
make.fun **rubiks-cube-solver-01-run-20261129** bounty ("Build the best Rubik's
Cube solver"). One run answers a whole set of 10 scrambled cubes:

```sh
node main.ts   # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

## How it works

- **Cubie model** — corner/edge permutation + orientation, with the 18 face
  turns as permutation tables.
- **Phase 1** — IDA* over all 18 moves into the G1 subgroup (oriented corners
  and edges, UD-slice edges in their slice), pruned by (slice, twist) and
  (slice, flip) tables built at startup by breadth-first search.
- **Phase 2** — IDA* inside G1 over the 10 quarter/half turns of U, D and the
  half turns of R, L, F, B, pruned by (corner-perm, slice-perm) and
  (edge-perm, slice-perm) tables.
- **Three orientations** — the search runs with each of the three axes as U/D
  and keeps the shortest solution that verifies on the original cube, so the
  two-phase minimum is taken over three different G1 subgroups instead of one.
- **Deterministic by construction** — every budget is a node count, never the
  wall clock, so two runs write byte-identical output. Pure Node built-ins,
  no network, nothing installed.

## Results on the kit practice set

| cube | moves | par | points |
|------|------:|----:|-------:|
| i001 | 16 | 14 | 812.5 |
| i002 | 19 | 15 | 698.6 |
| i003 | 20 | 14 | 592.0 |
| i004 | 20 | 14 | 592.0 |
| i005 | 17 | 16 | 908.7 |
| i006 | 20 | 14 | 592.0 |
| i007 | 20 | 14 | 592.0 |
| i008 | 19 | 15 | 698.6 |
| i009 | 20 | 16 | 712.0 |
| i010 | 20 | 15 | 650.0 |

Score **684,838** (mean 19.1 moves), against the house baseline two-phase
1.0.0's **564,967** (mean 21.7 moves) on the same set — about 21% higher.
Three freshly drawn random sets scored 659,213 / 735,941 / 712,245 against
the baseline's 559,706 / 574,511 / 570,927. Whole-set runtime is ~15 s
(budget 60 s).

---

<sub>Entered on [make.fun](https://make.fun/?ref=dfkzjsa3&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
