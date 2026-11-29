// rubiks-cube-solver: a two-phase solver with a bounded improvement search.
//
// Reads every instance under the input dir (i001..i010, cube.txt holding a
// 54-letter facelet string in Kociemba's U,R,F,D,L,B order) and writes a
// half-turn-metric move string to <output>/<id>/solution.txt.
//
// Method: Kociemba's two-phase algorithm. Phase 1 drives twist, flip and
// the UD-slice position to the G1 subgroup; phase 2 solves inside G1 with
// the UD/D turns and half turns of the side faces. Pruning tables for both
// phases are breadth-first distance tables over paired coordinates, built
// once at start-up. After a first solution is found, a deterministic
// improvement loop (fixed node budgets, never the wall clock, so repeated
// runs are byte-identical) tries shorter total lengths, also on the inverse
// cube, and a move-sequence reducer tidies the result.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------- cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// The six clockwise quarter turns as (cp, co, ep, eo), the standard cubie
// arithmetic for this numbering.
const Q = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// All 18 moves (face * 3 + power; power 0 quarter, 1 half, 2 counter-quarter)
// as cubie transforms, composed from the quarter turns.
const MV = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    const nxt = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
    for (let i = 0; i < 8; i++) { const s = Q[f].cp[i]; nxt.cp[i] = cur.cp[s]; nxt.co[i] = (cur.co[s] + Q[f].co[i]) % 3; }
    for (let i = 0; i < 12; i++) { const s = Q[f].ep[i]; nxt.ep[i] = cur.ep[s]; nxt.eo[i] = (cur.eo[s] + Q[f].eo[i]) % 2; }
    cur = nxt;
    MV.push({ cp: Uint8Array.from(cur.cp), co: Uint8Array.from(cur.co), ep: Uint8Array.from(cur.ep), eo: Uint8Array.from(cur.eo) });
  }
}

function applyMove(st, m) {
  const mv = MV[m];
  const cp = new Uint8Array(8), co = new Uint8Array(8), ep = new Uint8Array(12), eo = new Uint8Array(12);
  for (let i = 0; i < 8; i++) { const s = mv.cp[i]; cp[i] = st.cp[s]; co[i] = (st.co[s] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = mv.ep[i]; ep[i] = st.ep[s]; eo[i] = (st.eo[s] + mv.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

function applyMoves(st, moves) {
  let cur = st;
  for (const m of moves) cur = applyMove(cur, m);
  return cur;
}

function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

function inverseState(st) {
  const cp = new Uint8Array(8), co = new Uint8Array(8), ep = new Uint8Array(12), eo = new Uint8Array(12);
  for (let i = 0; i < 8; i++) { const c = st.cp[i]; cp[c] = i; co[c] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const e = st.ep[i]; ep[e] = i; eo[e] = st.eo[i]; }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------- facelet input
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CCOL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const ECOL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const cp = new Uint8Array(8), co = new Uint8Array(8), ep = new Uint8Array(12), eo = new Uint8Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CF[i][ori]], b = s[CF[i][(ori + 1) % 3]], c = s[CF[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CCOL[k][0] === a && CCOL[k][1] === b && CCOL[k][2] === c) { j = k; break; }
    if (j < 0) return null;
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (ECOL[k][0] === a && ECOL[k][1] === b) { j = k; break; }
    if (j < 0) { for (let k = 0; k < 12; k++) if (ECOL[k][0] === b && ECOL[k][1] === a) { j = k; o = 1; break; } }
    if (j < 0) return null;
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// --------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permRank(a, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    rank += cnt * FACT[n - 1 - i];
  }
  return rank;
}
function permUnrank(rank, n, base) {
  const out = new Array(n);
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(base + i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (rank / f) | 0;
    rank -= d * f;
    out[i] = rest.splice(d, 1)[0];
  }
  return out;
}
function twistOf(co) { let v = 0; for (let i = 0; i < 7; i++) v = v * 3 + co[i]; return v; }
function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = v * 2 + eo[i]; return v; }

// UD-slice position combinations: all C(12,4) position sets of the slice edges.
const SLICE_COMBOS = [];
const SLICE_RANK = new Map();
{
  const cur = [];
  const rec = (start, left) => {
    if (left === 0) {
      const mask = cur.reduce((a, p) => a | (1 << p), 0);
      SLICE_RANK.set(mask, SLICE_COMBOS.length);
      SLICE_COMBOS.push(cur.slice());
      return;
    }
    for (let p = start; p <= 12 - left; p++) { cur.push(p); rec(p + 1, left - 1); cur.pop(); }
  };
  rec(0, 4);
}
const SLICE_GOAL = SLICE_RANK.get(0b111100000000);
function sliceOf(ep) {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return SLICE_RANK.get(mask);
}

// ------------------------------------------------------------ move tables
function buildTables() {
  const id = { cp: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]), co: new Uint8Array(8), ep: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), eo: new Uint8Array(12) };
  const twistMove = new Uint16Array(2187 * 18);
  for (let c = 0; c < 2187; c++) {
    const co = new Uint8Array(8);
    let v = c, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    const st = { cp: id.cp, co, ep: id.ep, eo: id.eo };
    for (let m = 0; m < 18; m++) twistMove[c * 18 + m] = twistOf(applyMove(st, m).co);
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let c = 0; c < 2048; c++) {
    const eo = new Uint8Array(12);
    let v = c, sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; sum += eo[i]; }
    eo[11] = sum % 2;
    const st = { cp: id.cp, co: id.co, ep: id.ep, eo };
    for (let m = 0; m < 18; m++) flipMove[c * 18 + m] = flipOf(applyMove(st, m).eo);
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let c = 0; c < 495; c++) {
    const pos = SLICE_COMBOS[c];
    const ep = new Uint8Array(12);
    let si = 0, ui = 0;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? 8 + (si++) : (ui++);
    const st = { cp: id.cp, co: id.co, ep, eo: id.eo };
    for (let m = 0; m < 18; m++) sliceMove[c * 18 + m] = sliceOf(applyMove(st, m).ep);
  }
  const cpMove = new Uint16Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const st = { cp: Uint8Array.from(permUnrank(c, 8, 0)), co: id.co, ep: id.ep, eo: id.eo };
    for (let m = 0; m < 18; m++) cpMove[c * 18 + m] = permRank(applyMove(st, m).cp, 8);
  }
  const epMove = new Uint16Array(40320 * 18);
  const spMove = new Uint8Array(24 * 18);
  for (let c = 0; c < 40320; c++) {
    const ep = Uint8Array.from([...permUnrank(c, 8, 0), 8, 9, 10, 11]);
    const st = { cp: id.cp, co: id.co, ep, eo: id.eo };
    for (let m = 0; m < 18; m++) {
      const ne = applyMove(st, m).ep;
      let ok = true;
      for (let i = 0; i < 8; i++) if (ne[i] >= 8) { ok = false; break; }
      epMove[c * 18 + m] = ok ? permRank(ne.subarray(0, 8), 8) : 0;
    }
  }
  for (let c = 0; c < 24; c++) {
    const ep = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, ...permUnrank(c, 4, 8)]);
    const st = { cp: id.cp, co: id.co, ep, eo: id.eo };
    for (let m = 0; m < 18; m++) {
      const ne = applyMove(st, m).ep;
      let ok = true;
      for (let i = 8; i < 12; i++) if (ne[i] < 8) { ok = false; break; }
      spMove[c * 18 + m] = ok ? permRank(Array.from(ne.subarray(8, 12), (x) => x - 8), 4) : 0;
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2SET = new Set(P2MOVES);

function bfs(sizeA, sizeB, moveA, moveB, moves) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const qa = new Int32Array(sizeA * sizeB);
  const qb = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  qa[tail] = 0; qb[tail] = 0; tail++;
  dist[0] = 0;
  // start states are (0, goalB) for the phase-1 tables and (0,0) for phase 2;
  // the caller passes already-shifted tables so the start is always (0,0).
  while (head < tail) {
    const a = qa[head], b = qb[head]; head++;
    const d = dist[a * sizeB + b] + 1;
    const ba = a * 18, bb = b * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const na = moveA[ba + m], nb = moveB[bb + m];
      const idx = na * sizeB + nb;
      if (dist[idx] === 255) { dist[idx] = d; qa[tail] = na; qb[tail] = nb; tail++; }
    }
  }
  return dist;
}

let T = null;
function initTables() {
  const tb = buildTables();
  // Shift the slice coordinate so the phase-1 goal is index 0: relabel by
  // xor-free permutation -- instead, bake the goal into the BFS start by
  // swapping rows: build distance tables with start (0, SLICE_GOAL) directly.
  const bfsFrom = (sizeA, sizeB, moveA, moveB, moves, startB) => {
    const dist = new Uint8Array(sizeA * sizeB).fill(255);
    const qa = new Int32Array(sizeA * sizeB);
    const qb = new Int32Array(sizeA * sizeB);
    let head = 0, tail = 0;
    qa[tail] = 0; qb[tail] = startB; tail++;
    dist[startB] = 0;
    while (head < tail) {
      const a = qa[head], b = qb[head]; head++;
      const d = dist[a * sizeB + b] + 1;
      const ba = a * 18, bb = b * 18;
      for (let k = 0; k < moves.length; k++) {
        const m = moves[k];
        const na = moveA[ba + m], nb = moveB[bb + m];
        const idx = na * sizeB + nb;
        if (dist[idx] === 255) { dist[idx] = d; qa[tail] = na; qb[tail] = nb; tail++; }
      }
    }
    return dist;
  };
  const prunTS = bfsFrom(2187, 495, tb.twistMove, tb.sliceMove, ALL18, SLICE_GOAL);
  const prunFS = bfsFrom(2048, 495, tb.flipMove, tb.sliceMove, ALL18, SLICE_GOAL);
  const prunCS = bfsFrom(40320, 24, tb.cpMove, tb.spMove, P2MOVES, 0);
  const prunES = bfsFrom(40320, 24, tb.epMove, tb.spMove, P2MOVES, 0);
  T = { ...tb, prunTS, prunFS, prunCS, prunES };
}

// ------------------------------------------------------------------ search
const AXIS = [0, 1, 2, 0, 1, 2];
function canNext(lastFace, face) {
  if (lastFace < 0) return true;
  if (face === lastFace) return false;
  if (AXIS[face] === AXIS[lastFace] && face < lastFace) return false;
  return true;
}

class Budget {
  constructor(n) { this.n = n; }
  hit() { if (--this.n < 0) throw BUDGET_OUT; }
}
const BUDGET_OUT = { budget: true };

// Collect up to `cap` phase-1 solutions of exactly `target` moves.
function phase1Collect(tw, fl, sl, target, cap, budget) {
  const out = [];
  const moves = [];
  const dfs = (tw, fl, sl, depth, lastFace) => {
    if (out.length >= cap) return;
    budget.hit();
    const h = Math.max(T.prunTS[tw * 495 + sl], T.prunFS[fl * 495 + sl]);
    if (depth + h > target) return;
    if (h === 0) {
      if (depth === target && (depth === 0 || !P2SET.has(moves[depth - 1]))) out.push(moves.slice());
      return;
    }
    if (depth === target) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!canNext(lastFace, face)) continue;
      moves.push(m);
      dfs(T.twistMove[tw * 18 + m], T.flipMove[fl * 18 + m], T.sliceMove[sl * 18 + m], depth + 1, face);
      moves.pop();
      if (out.length >= cap) return;
    }
  };
  dfs(tw, fl, sl, 0, -1);
  return out;
}

// Phase-2 IDA*: returns a move list of length <= limit solving the G1 state
// given by (cp, ep, sp), or null.
function phase2Solve(cp, ep, sp, limit, budget) {
  const moves = [];
  let found = null;
  const dfs = (cp, ep, sp, depth, lastFace) => {
    if (found) return;
    budget.hit();
    const h = Math.max(T.prunCS[cp * 24 + sp], T.prunES[ep * 24 + sp]);
    if (depth + h > limit) return;
    if (h === 0) { found = moves.slice(); return; }
    if (depth === limit) return;
    for (const m of P2MOVES) {
      const face = (m / 3) | 0;
      if (!canNext(lastFace, face)) continue;
      moves.push(m);
      dfs(T.cpMove[cp * 18 + m], T.epMove[ep * 18 + m], T.spMove[sp * 18 + m], depth + 1, face);
      moves.pop();
      if (found) return;
    }
  };
  dfs(cp, ep, sp, 0, -1);
  return found;
}

function phase2Coords(st) {
  return {
    cp: permRank(st.cp, 8),
    ep: permRank(st.ep.subarray(0, 8), 8),
    sp: permRank(Array.from(st.ep.subarray(8, 12), (x) => x - 8), 4),
  };
}
function phase2Heu(c) {
  return Math.max(T.prunCS[c.cp * 24 + c.sp], T.prunES[c.ep * 24 + c.sp]);
}

// Anytime two-phase search: enumerate phase-1 solutions by increasing
// phase-1 depth, try each (cheapest phase-2 lower bound first) against the
// incumbent's length, and keep the best complete solution found within a
// fixed node budget. Runs on the cube and on its inverse; an inverse-cube
// solution is mapped back by inverting the move sequence.
function solveAnytime(st, nodeCap) {
  const budget = new Budget(nodeCap);
  let best = null;
  const variants = [
    { state: st, inv: false },
    { state: inverseState(st), inv: true },
  ];
  try {
    for (const v of variants) {
      const tw = twistOf(v.state.co), fl = flipOf(v.state.eo), sl = sliceOf(v.state.ep);
      const h1 = Math.max(T.prunTS[tw * 495 + sl], T.prunFS[fl * 495 + sl]);
      for (let a = h1; a <= 16; a++) {
        const sols = phase1Collect(tw, fl, sl, a, 1000, budget);
        const cand = [];
        for (const s of sols) {
          const st2 = applyMoves(v.state, s);
          const c = phase2Coords(st2);
          cand.push({ s, c, h2: phase2Heu(c) });
        }
        cand.sort((x, y) => x.h2 - y.h2);
        let attempts = 0;
        for (const { s, c, h2 } of cand) {
          if (attempts >= 60) break;
          const limit = (best ? best.length : 31) - a - 1;
          if (limit < 0) continue;
          if (a + h2 > (best ? best.length - 1 : 30)) continue;
          attempts++;
          const s2 = phase2Solve(c.cp, c.ep, c.sp, limit, budget);
          if (s2) {
            let full = s.concat(s2);
            if (v.inv) full = invertMoves(full);
            full = reduceMoves(full);
            if (!best || full.length < best.length) best = full;
          }
        }
        if (best && best.length <= 16) return best;
      }
    }
  } catch (e) { if (e !== BUDGET_OUT) throw e; }
  return best;
}

function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    const p = m % 3;
    out.push(m - p + (p === 1 ? 1 : p === 0 ? 2 : 0));
  }
  return out;
}

// Reduce a move sequence: merge same-face neighbours and X Y X patterns on
// one axis (X and Y commute), repeatedly.
function reduceMoves(moves) {
  const pow = (m) => (m % 3) + 1; // quarter turns clockwise: 1, 2, 3
  const mk = (face, p) => face * 3 + (p - 1); // p in 1..3
  let arr = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < arr.length; i++) {
      const a = arr[i], b = arr[i + 1];
      const fa = (a / 3) | 0, fb = (b / 3) | 0;
      if (fa === fb) {
        const p = (pow(a) + pow(b)) % 4;
        arr.splice(i, 2, ...(p === 0 ? [] : [mk(fa, p)]));
        changed = true;
        break;
      }
      if (i + 2 < arr.length) {
        const c = arr[i + 2];
        const fc = (c / 3) | 0;
        if (fc === fa && AXIS[fb] === AXIS[fa]) {
          const p = (pow(a) + pow(c)) % 4;
          arr.splice(i, 3, ...(p === 0 ? [b] : [mk(fa, p), b]));
          changed = true;
          break;
        }
      }
    }
  }
  return arr;
}

// Split-point re-optimization: for every prefix of a known solution that
// lands in G1, re-solve the remaining G1 state with a focused phase-2
// search that only accepts a shorter suffix. Deep searches on single
// states are far cheaper per improvement than broad enumeration.
function reoptimizeSplits(st, solution, budget) {
  let best = solution;
  const states = [st];
  for (const m of solution) states.push(applyMove(states[states.length - 1], m));
  for (let i = solution.length - 1; i >= 0; i--) {
    const stI = states[i];
    if (twistOf(stI.co) !== 0 || flipOf(stI.eo) !== 0 || sliceOf(stI.ep) !== SLICE_GOAL) continue;
    const c = phase2Coords(stI);
    const room = best.length - i - 1;
    if (room < phase2Heu(c)) continue;
    try {
      const s2 = phase2Solve(c.cp, c.ep, c.sp, room, budget);
      if (s2) {
        const cand = reduceMoves(solution.slice(0, i).concat(s2));
        if (cand.length < best.length) best = cand;
      }
    } catch (e) { if (e !== BUDGET_OUT) throw e; break; }
  }
  return best;
}

function solveCube(st) {
  if (isSolved(st)) return [];
  let best = solveAnytime(st, 90000000);
  if (!best) return null;
  try {
    best = reoptimizeSplits(st, best, new Budget(45000000));
    const invSol = reoptimizeSplits(inverseState(st), invertMoves(best), new Budget(45000000));
    const back = reduceMoves(invertMoves(invSol));
    if (back.length < best.length) best = back;
  } catch (e) { if (e !== BUDGET_OUT) throw e; }
  return best;
}

// ---------------------------------------------------------------------- main
initTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const NAMES = ['', '2', "'"];
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const st = fromFacelets(text);
  let out = '';
  if (st) {
    const sol = solveCube(st);
    if (sol && isSolved(applyMoves(st, sol))) out = sol.map((m) => FACES[(m / 3) | 0] + NAMES[m % 3]).join(' ');
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out + '\n');
}
