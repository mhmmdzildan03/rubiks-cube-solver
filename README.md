# Rubik's Cube Solver

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mhmmdzildan03/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mhmmdzildan03/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A two-phase Rubik's Cube solver for the [make.fun](https://make.fun) bounty
[Build the best Rubik's Cube solver](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

`main.ts` (Node 22, no dependencies) reads every instance under `/input`
(`i001`..`i010`, each holding a 54-letter facelet string in Kociemba's
U,R,F,D,L,B order) and writes a half-turn-metric move string to
`/output/<id>/solution.txt`.

Method: Kociemba's two-phase algorithm with breadth-first pruning tables
over paired coordinates, an anytime improvement search (fixed node budgets,
never the wall clock, so repeated runs are byte-identical) over the cube and
its inverse, split-point re-optimization of found solutions, and a
move-sequence reducer.

Run it the way the grader does:

```sh
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
```
