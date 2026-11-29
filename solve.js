// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly the answer makefun-diff 1.0.0 returns for the same
// input: the same patch text, code unit for code unit. Nothing about the rule
// changes; only how fast it is computed:
//
//   1. Lines are interned once to small integers (on the flat strings split()
//      returns, never on a rebuilt "line + newline" string), so the search and
//      the upper-bound pass compare ints, not strings. A line's id carries its
//      newline flag, so "foo\n" and a trailing "foo" stay different lines.
//   2. Myers's greedy search runs over flat Int32Array V-rows instead of one
//      linked-list path object per step (the reference allocates a path object
//      for every (d, k) it visits).
//   3. The search is pruned with an upper bound U on the edit distance: at
//      depth d only diagonals k with |k - (n - m)| <= U - d can still reach the
//      end in time, and the true path never leaves that band, so the pruned
//      search finds the reference's exact first-reaching path. U comes from a
//      patience pass (unique lines, longest increasing subsequence, exact gap
//      distances), which always names a real edit script, so U >= D; and if a
//      pruned search ever failed to reach the end by U, the unpruned search
//      runs instead -- a pruned search that cannot terminate by U proves its
//      bound was no bound at all.
//   4. The common prefix/suffix trim runs on the interned ids, and the patch
//      writer is the reference's: same hunks, same context, same headers.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds: kept, deleted, inserted. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A V-row entry meaning "no path reached this diagonal at this depth". */
const NO_PATH = -2;

/** Gaps this big or bigger take the loose bound instead of an exact distance. */
const GAP_EXACT_MAX = 256;

/** Scratch rows for the gap-distance search, grown as needed. */
let distPrev = new Int32Array(64);
let distCur = new Int32Array(64);

/**
 * A text split into lines: `parts` holds the pieces between "\n"s, `n` the line
 * count (a last piece with no "\n" is a line too; the empty text has none), and
 * `endsNL` whether the text ends in a newline. Line i's content is parts[i];
 * it ends in a newline unless it is the last line and !endsNL.
 */
function splitLines(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const endsNL = parts[last] === '';
  return { parts, n: last + (endsNL ? 0 : 1), endsNL };
}

/** Whether line i of a split text ends in a newline. */
function lineHasNL(t, i) {
  return i < t.n - 1 || t.endsNL;
}

/**
 * The exact edit distance of a[a0..a1) into b[b0..b1), two Int32Array views of
 * interned line ids -- Myers's greedy search with two rows, distance only.
 */
function gapDistance(a, a0, a1, b, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return m;
  if (m === 0) return n;
  if (distPrev.length < 2) {
    distPrev = new Int32Array(64);
    distCur = new Int32Array(64);
  }
  let x = -1;
  while (x + 1 < n && x + 1 < m && a[a0 + x + 1] === b[b0 + x + 1]) x++;
  if (x + 1 >= n && x + 1 >= m) return 0;
  let prev = distPrev;
  let cur = distCur;
  prev[0] = x;
  for (let d = 1; d <= n + m; d++) {
    if (cur.length < d + 1) {
      const grown = new Int32Array((d + 1) * 2);
      cur = grown;
      if (d + 1 > distCur.length) distCur = cur;
    }
    for (let k = -d, j = 0; k <= d; k += 2, j++) {
      let del = NO_PATH;
      let ins = NO_PATH;
      if (j - 1 >= 0) {
        const pv = prev[j - 1];
        if (pv !== NO_PATH && pv + 1 < n) del = pv + 1;
      }
      if (j < d) {
        const pv = prev[j];
        if (pv !== NO_PATH && pv - k < m) ins = pv;
      }
      if (del === NO_PATH && ins === NO_PATH) {
        cur[j] = NO_PATH;
        continue;
      }
      let xx = del >= ins ? del : ins;
      let yy = xx - k;
      while (xx + 1 < n && yy + 1 < m && a[a0 + xx + 1] === b[b0 + yy + 1]) {
        xx++;
        yy++;
      }
      cur[j] = xx;
      if (xx + 1 >= n && yy + 1 >= m) {
        distPrev = prev;
        distCur = cur;
        return d;
      }
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return n + m;
}

/**
 * An upper bound on the edit distance of a into b (Int32Array views of interned
 * ids): a patience pass. Lines unique in both texts, in order, anchor the match
 * (their longest increasing subsequence); each gap between anchors costs its
 * exact distance, or its loose delete-all/insert-all cost when it is big. The
 * anchors plus the gap scripts are a real edit script, so the sum is >= D.
 */
function upperBound(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;
  // How often each id occurs in each text.
  let maxId = 0;
  for (let i = 0; i < n; i++) if (a[i] > maxId) maxId = a[i];
  for (let j = 0; j < m; j++) if (b[j] > maxId) maxId = b[j];
  const cntA = new Int32Array(maxId + 1);
  const cntB = new Int32Array(maxId + 1);
  for (let i = 0; i < n; i++) cntA[a[i]]++;
  for (let j = 0; j < m; j++) cntB[b[j]]++;
  // First position in b of each id unique in b (-1 otherwise).
  const posB = new Int32Array(maxId + 1).fill(-1);
  for (let j = 0; j < m; j++) if (cntB[b[j]] === 1) posB[b[j]] = j;
  // Anchor candidates: ids unique in both, in increasing i.
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const c = a[i];
    if (cntA[c] === 1 && posB[c] >= 0) pairs.push([i, posB[c]]);
  }
  // Longest increasing subsequence of the j's, with parent pointers.
  const tails = [];
  const prevIdx = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const j = pairs[i][1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[i] = tails[lo - 1];
    if (lo === tails.length) tails.push(i);
    else tails[lo] = i;
  }
  const anchors = [];
  let cur = tails.length > 0 ? tails[tails.length - 1] : -1;
  while (cur !== -1) {
    anchors.push(pairs[cur]);
    cur = prevIdx[cur];
  }
  anchors.reverse();
  anchors.push([n, m]);
  // Sum the gap costs.
  let U = 0;
  let pi = -1;
  let pj = -1;
  for (const [i, j] of anchors) {
    const ga = i - pi - 1;
    const gb = j - pj - 1;
    if (ga === 0) U += gb;
    else if (gb === 0) U += ga;
    else if (ga + gb <= GAP_EXACT_MAX) U += gapDistance(a, pi + 1, i, b, pj + 1, j);
    else U += ga + gb;
    pi = i;
    pj = j;
  }
  return U;
}

/**
 * The runs of the edit script of a into b, two Int32Array views of interned line
 * ids: [{ kind, count }], in order -- the reference's greedy search, replayed
 * exactly (furthest into the old text, deletion on a tie, no edge pruning, every
 * snake followed as far as it goes, first path to reach both ends wins). With an
 * upper bound U (a real script's length, >= D) only the diagonals that can still
 * reach the end in time are visited; without one (U null) every diagonal is.
 * Returns null when a bounded search did not reach the end by U.
 */
function editRuns(a, b, U) {
  const n = a.length;
  const m = b.length;
  const kStar = n - m;

  // V-rows in one flat array; voff[d] is where row d starts, row d holding the
  // diagonals k = -d..d in steps of 2 (d + 1 entries, index (k + d) / 2).
  let cap = 2048;
  let vs = new Int32Array(cap);
  const voff = [0];

  // Depth 0: the snake from (-1, -1) on diagonal 0.
  let x = -1;
  while (x + 1 < n && x + 1 < m && a[x + 1] === b[x + 1]) x++;
  vs[0] = x;
  if (x + 1 >= n && x + 1 >= m) return x >= 0 ? [{ kind: KEEP, count: x + 1 }] : [];

  const dMax = U === null ? n + m : U;
  let D = -1;
  let kF = 0;
  outer: for (let d = 1; d <= dMax; d++) {
    const prevOff = voff[d - 1];
    const off = prevOff + d;
    voff[d] = off;
    if (off + d + 1 > cap) {
      const grown = new Int32Array(cap * 2);
      grown.set(vs.subarray(0, off));
      vs = grown;
      cap *= 2;
    }
    // Diagonals that can still reach the end: |k - kStar| <= U - d (all of them
    // when unbounded), with k = -d..d in steps of 2.
    let kLo = -d;
    let kHi = d;
    if (U !== null) {
      const band = U - d;
      if (kStar - band > kLo) kLo = kStar - band;
      if (kStar + band < kHi) kHi = kStar + band;
      if (((kLo - d) & 1) !== 0) kLo++;
      if (((kHi - d) & 1) !== 0) kHi--;
    }
    const jLo = (kLo + d) >> 1;
    let pvPrev = jLo > 0 ? vs[prevOff + jLo - 1] : NO_PATH;
    for (let k = kLo, j = jLo; k <= kHi; k += 2, j++) {
      // Deletion candidate: one old line past row d-1's path on diagonal k-1.
      // Insertion candidate: one new line past its path on diagonal k+1.
      const pvAdd = j < d ? vs[prevOff + j] : NO_PATH;
      let del = NO_PATH;
      let ins = NO_PATH;
      if (pvPrev !== NO_PATH && pvPrev + 1 < n) del = pvPrev + 1;
      if (pvAdd !== NO_PATH && pvAdd - k < m) ins = pvAdd;
      pvPrev = pvAdd;
      if (del === NO_PATH && ins === NO_PATH) {
        vs[off + j] = NO_PATH;
        continue;
      }
      let xx = del >= ins ? del : ins;
      let yy = xx - k;
      while (xx + 1 < n && yy + 1 < m && a[xx + 1] === b[yy + 1]) {
        xx++;
        yy++;
      }
      vs[off + j] = xx;
      if (xx + 1 >= n && yy + 1 >= m) {
        D = d;
        kF = k;
        break outer;
      }
    }
  }
  if (D < 0) return null;

  // Walk the rows backwards from the first depth that reached both ends,
  // replaying the choice at every step: the edit, then the snake that followed.
  const steps = [];
  let k = kF;
  let xx = vs[voff[D] + ((kF + D) >> 1)];
  for (let d = D; d >= 1; d--) {
    const prevOff = voff[d - 1];
    const j = (k + d) >> 1;
    let del = NO_PATH;
    let ins = NO_PATH;
    if (j - 1 >= 0) {
      const pv = vs[prevOff + j - 1];
      if (pv !== NO_PATH && pv + 1 < n) del = pv + 1;
    }
    if (j < d) {
      const pv = vs[prevOff + j];
      if (pv !== NO_PATH && pv - k < m) ins = pv;
    }
    let xPre;
    let op;
    if (del >= ins) {
      op = DELETE;
      xPre = del;
      k = k - 1;
    } else {
      op = INSERT;
      xPre = ins;
      k = k + 1;
    }
    steps.push({ op, keep: xx - xPre });
    xx = vs[voff[d - 1] + ((k + d - 1) >> 1)];
  }

  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  push(KEEP, vs[0] + 1);
  for (let i = steps.length - 1; i >= 0; i--) {
    push(steps[i].op, 1);
    push(KEEP, steps[i].keep);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, part, hasNL) {
  return hasNL ? `${op}${part}\n` : `${op}${part}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the reference's rule). */
function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const ta = splitLines(input.old);
  const tb = splitLines(input.new);
  const n = ta.n;
  const m = tb.n;

  // Intern each distinct line content once; a line's id carries its newline
  // flag, so equal lines share an id in both texts and "x\n" differs from "x".
  const ids = new Map();
  const ai = new Int32Array(n);
  const bi = new Int32Array(m);
  let next = 0;
  for (let i = 0; i < n; i++) {
    const s = ta.parts[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    ai[i] = id * 2 + (lineHasNL(ta, i) ? 1 : 0);
  }
  for (let i = 0; i < m; i++) {
    const s = tb.parts[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = next++;
      ids.set(s, id);
    }
    bi[i] = id * 2 + (lineHasNL(tb, i) ? 1 : 0);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;

  const midA = ai.subarray(prefix, n - suffix);
  const midB = bi.subarray(prefix, m - suffix);
  let runs = null;
  if (midA.length === 0 && midB.length === 0) {
    runs = [];
  } else {
    const U = upperBound(midA, midB);
    runs = editRuns(midA, midB, U);
    if (runs === null) runs = editRuns(midA, midB, null);
  }
  if (prefix > 0) runs.unshift({ kind: KEEP, count: prefix });
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', ta.parts[at], lineHasNL(ta, at)));
      for (let i = 0; i < c.dels; i++) out.push(written('-', ta.parts[c.o + i], lineHasNL(ta, c.o + i)));
      for (let i = 0; i < c.ins; i++) out.push(written('+', tb.parts[c.p + i], lineHasNL(tb, c.p + i)));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', ta.parts[at], lineHasNL(ta, at)));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
