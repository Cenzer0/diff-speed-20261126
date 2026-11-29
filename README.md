# diff-speed-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Cenzer0/diff-speed-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Cenzer0/diff-speed-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: the same patch for every input, computed faster. On the kit's practice set (4 cases, ~26,000 lines each) it runs about 3x faster than the house baseline, with byte-identical answers on every case.

## How it works

`main.ts` is the house driver, unchanged: it reads every case from `/input/cases.json`, answers each with `run()` from `solve.js`, and writes `/output/answers.json`. All of the speed is in `solve.js`, which keeps makefun-diff's exact rule and changes only how it is computed:

- **Interned lines.** Every distinct line is interned once to a small integer (on the flat strings `split()` returns, never on a rebuilt `"line" + "\n"` string), so the search compares ints, not strings. A line's id carries its newline flag, so `"foo\n"` and a trailing `"foo"` stay different lines.
- **Flat V-rows.** Myers's greedy search runs over `Int32Array` V-rows, one row per edit depth, instead of one linked-list path object per step — the reference allocates a path object for every `(d, k)` it visits.
- **Patience-pruned search.** The search is pruned with an upper bound `U` on the edit distance: at depth `d` only diagonals `k` with `|k - (n - m)| <= U - d` can still reach the end in time, and the true path never leaves that band, so the pruned search finds the reference's exact first-reaching path (furthest into the old text, deletion on a tie, no edge pruning, every snake followed as far as it goes). `U` comes from a patience pass — lines unique in both texts, their longest increasing subsequence, exact gap distances — which always names a real edit script, so `U >= D`. If a pruned search ever failed to reach the end by `U`, the unpruned search runs instead.
- **Same patch writer.** Prefix/suffix trimming and the hunk formatting are the reference's own: same hunks, same 3 lines of context, same headers.

Correctness was checked against the reference on the kit's practice set (4/4 identical) and on 1,200+ fuzzed cases — edge cases (empty texts, no trailing newline, CRLF, bare endings), repeated-line runs, moved blocks, tiny alphabets, and mostly-different texts — with zero mismatches.

## Run it

Node 22.18 or later (it runs `main.ts` as it is), standard library only, no network, fully deterministic — two runs write the same bytes.

```sh
MAKEFUN_INPUT_DIR=./input MAKEFUN_OUTPUT_DIR=./output node main.ts
```

`./input/cases.json` holds a JSON array of `{id, input}` with `input` as `{old, new}`; `./output/answers.json` holds one patch string per case, in order.

## Layout

- `main.ts` — the driver (house baseline, unchanged)
- `solve.js` — the fast diff (`run(input)` returns makefun-diff 1.0.0's patch)
- `package.json` — `{"type": "module"}`

---

<sub>Entered on [make.fun](https://make.fun/?ref=7gqwf76w&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
