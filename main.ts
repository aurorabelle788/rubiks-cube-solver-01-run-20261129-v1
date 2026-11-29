// Rubik's Cube solver — my own two-phase (Kociemba-style) implementation.
//
// One run answers all 10 cubes of a set within a fixed node budget (never the
// wall clock, so two executions write identical bytes). The search is Herbert
// Kociemba's two-phase algorithm, implemented here from scratch: cubie model,
// twist/flip/slice/corner/edge coordinates with my own combinatorial ranking,
// pruning tables built by breadth-first search at startup, and an iterative
// deepening phase-1 search that enumerates subgroup states and runs a phase-2
// search on each, keeping the shortest solution found. Each cube is also tried
// in several whole-cube orientations (a different U/D axis changes what the
// two-phase search finds first), and the shortest solution over all tried
// orientations wins. Pure Node stdlib, no network, no randomness, no clock.
//
// Input:  /input/<id>/cube.txt — 54-letter facelet string, Kociemba order U,R,F,D,L,B.
// Output: /output/<id>/solution.txt — moves separated by spaces, half-turn metric.
//
// Usage (also how the grader runs it): node main.ts
// Locally: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Combinatorics: binomial coefficients, combination ranking (colex order),
// permutation ranking (Lehmer code). All small, exact, deterministic.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK = Array.from({ length: 13 }, () => new Array(13).fill(0));
for (let n = 0; n <= 12; n++) {
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

/** Rank of a sorted k-subset of {0..n-1} in colex order. */
function combRank(pos) {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += CNK[pos[i]][i + 1];
  return r;
}

/** Inverse of combRank: the sorted k-subset of {0..n-1} with the given rank. */
function combUnrank(rank, n, k) {
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    for (let q = n - 1; q >= i; q--) {
      if (CNK[q][i + 1] <= rank) { p = q; break; }
    }
    pos[i] = p;
    rank -= CNK[p][i + 1];
  }
  return pos;
}

/** Lehmer-code rank of a permutation of 0..n-1. */
function permRank(a) {
  const n = a.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    r = r * (n - i) + c;
  }
  return r;
}

/** Inverse of permRank. */
function permUnrank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (rank / f) | 0;
    rank %= f;
    out[i] = avail.splice(d, 1)[0];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cube model. Faces U,R,F,D,L,B. A move number is face*3 + power (0 quarter,
// 1 half, 2 counter-quarter). The six face turns below are the competition's
// own move definitions (generator/subject/cube.mjs): a quarter turn of a face
// as seen looking at it, as a permutation of the 8 corners and 12 edges plus
// orientation deltas.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet layout (Kociemba order, faces U,R,F,D,L,B, nine facelets each).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function freshCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function resetCube(c) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
}

/** Applies one quarter turn of face `face` to cube c (in place). */
function applyFace(c, face) {
  const b = BASIC[face];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

/** Applies move number m (face*3 + power) to cube c (in place). */
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, face);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** Parses a 54-letter facelet string into cubies, or null when it names no cube. */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Each has a set(c, index) / get(c) pair; a move table is built
// by setting each index, turning, and reading the result. The solved state is
// index 0 in every coordinate.
//   twist    2187  corner orientations (co[0..6] base 3)
//   flip     2048  edge orientations (eo[0..10] base 2)
//   slice   11880  UD-slice edges FR,FL,BL,BR: which 4 slots (495, ranked so the
//                  solved slots {8,9,10,11} rank 0) x their order (24)
//   corner6 20160  corners URF..DLF: which 6 of 8 slots (28) x their order (720)
//   edge6   20160  edges UR..DF: which 6 of the 8 non-slice slots (28) x order (720)
//   edge3a   1320  edges UR,UF,UL: which 3 of 12 slots (220) x order (6)
//   edge3b   1320  edges UB,DR,DF: which 3 of 12 slots (220) x order (6)
//   sliceP     24  order of the slice edges within slots 8..11
//   parity      2  corner permutation parity
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_FRTOBR = 11880;
const N_CORNER6 = 20160;
const N_EDGE6 = 20160;
const N_EDGE3 = 1320;
const N_SLICEP = 24;

function setTwist(c, v) {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    const o = v % 3;
    v = (v / 3) | 0;
    c.co[i] = o;
    s += o;
  }
  c.co[7] = (3 - (s % 3)) % 3;
  for (let i = 0; i < 8; i++) c.cp[i] = i;
}
function getTwist(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}

function setFlip(c, v) {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    const o = v % 2;
    v = (v / 2) | 0;
    c.eo[i] = o;
    s += o;
  }
  c.eo[11] = (2 - (s % 2)) % 2;
  for (let i = 0; i < 12; i++) c.ep[i] = i;
}
function getFlip(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}

/** Places a set of pieces: `pieces` (values) at `pos` slots in `ord` order, the rest ascending. */
function placePieces(ep, pieces, pos, ord) {
  const inPos = new Array(12).fill(false);
  for (const p of pos) inPos[p] = true;
  const rest = [];
  for (let e = 0; e < 12; e++) if (!pieces.includes(e)) rest.push(e);
  let r = 0;
  for (let s = 0; s < 12; s++) {
    if (inPos[s]) continue;
    ep[s] = rest[r++];
  }
  for (let j = 0; j < pos.length; j++) ep[pos[j]] = pieces[ord[j]];
}

function setSlice(c, v) {
  const comb = (v / 24) | 0;
  const perm = v % 24;
  const pos = combUnrank(N_SLICE - 1 - comb, 12, 4);
  const ord = permUnrank(perm, 4);
  placePieces(c.ep, [8, 9, 10, 11], pos, ord);
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}
function getSlice(c) {
  const pos = [];
  const seq = [];
  for (let s = 0; s < 12; s++) {
    if (c.ep[s] >= 8) { pos.push(s); seq.push(c.ep[s] - 8); }
  }
  return (N_SLICE - 1 - combRank(pos)) * 24 + permRank(seq);
}

function setCorner6(c, v) {
  const comb = (v / 720) | 0;
  const perm = v % 720;
  const pos = combUnrank(comb, 8, 6);
  const ord = permUnrank(perm, 6);
  const inPos = new Array(8).fill(false);
  for (const p of pos) inPos[p] = true;
  const rest = [];
  for (let s = 0; s < 8; s++) if (!inPos[s]) rest.push(s);
  for (let j = 0; j < 6; j++) c.cp[pos[j]] = ord[j];
  c.cp[rest[0]] = 6;
  c.cp[rest[1]] = 7;
  for (let i = 0; i < 8; i++) c.co[i] = 0;
}
function getCorner6(c) {
  const pos = [];
  const seq = [];
  for (let s = 0; s < 8; s++) {
    if (c.cp[s] <= 5) { pos.push(s); seq.push(c.cp[s]); }
  }
  return combRank(pos) * 720 + permRank(seq);
}

function setEdge6(c, v) {
  const comb = (v / 720) | 0;
  const perm = v % 720;
  const pos = combUnrank(comb, 8, 6);
  const ord = permUnrank(perm, 6);
  const inPos = new Array(8).fill(false);
  for (const p of pos) inPos[p] = true;
  const rest = [];
  for (let s = 0; s < 8; s++) if (!inPos[s]) rest.push(s);
  for (let i = 0; i < 12; i++) c.ep[i] = i;
  for (let j = 0; j < 6; j++) c.ep[pos[j]] = ord[j];
  c.ep[rest[0]] = 6;
  c.ep[rest[1]] = 7;
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}
function getEdge6(c) {
  const pos = [];
  const seq = [];
  for (let s = 0; s < 8; s++) {
    if (c.ep[s] <= 5) { pos.push(s); seq.push(c.ep[s]); }
  }
  return combRank(pos) * 720 + permRank(seq);
}

function setEdge3(c, pieces, v) {
  const comb = (v / 6) | 0;
  const perm = v % 6;
  const pos = combUnrank(comb, 12, 3);
  const ord = permUnrank(perm, 3);
  placePieces(c.ep, pieces, pos, ord);
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}
function getEdge3(c, pieces) {
  const pos = [];
  const seq = [];
  for (let s = 0; s < 12; s++) {
    const k = pieces.indexOf(c.ep[s]);
    if (k >= 0) { pos.push(s); seq.push(k); }
  }
  return combRank(pos) * 6 + permRank(seq);
}

function setSlicePerm(c, v) {
  const ord = permUnrank(v, 4);
  for (let i = 0; i < 12; i++) c.ep[i] = i;
  for (let j = 0; j < 4; j++) c.ep[8 + j] = 8 + ord[j];
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}
function getSlicePerm(c) {
  const seq = [];
  for (let s = 8; s < 12; s++) seq.push(c.ep[s] - 8);
  return permRank(seq);
}

/** Corner parity of a cube: 0 even, 1 odd. */
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------------------
// Tables. Move tables are Int32Array[size * 18]; pruning tables are
// Uint8Array (255 = unvisited during BFS). Built once at startup.
// ---------------------------------------------------------------------------

const T = {};
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
/** Parity flip of a move: a quarter turn is an odd corner permutation, a half turn even. */
const PARITY_MOVE = new Uint8Array(18);
for (let m = 0; m < 18; m++) PARITY_MOVE[m] = m % 3 === 1 ? 0 : 1;

/** Builds a move table: rows are coordinate values, columns the 18 moves. */
function buildMoveTable(size, setFn, getFn, moves) {
  const t = new Int32Array(size * 18);
  const c = freshCube();
  if (moves.length === 18) {
    for (let i = 0; i < size; i++) {
      resetCube(c);
      setFn(c, i);
      for (let face = 0; face < 6; face++) {
        for (let p = 0; p < 3; p++) {
          applyFace(c, face);
          t[i * 18 + face * 3 + p] = getFn(c);
        }
        applyFace(c, face); // fourth turn restores the set state
      }
    }
  } else {
    for (let i = 0; i < size; i++) {
      for (const m of moves) {
        resetCube(c);
        setFn(c, i);
        applyMove(c, m);
        t[i * 18 + m] = getFn(c);
      }
    }
  }
  return t;
}

/** Breadth-first pruning table over `size` states. `next(state, move)` gives the successor. */
function bfsPrune(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(s, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

function buildTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, setTwist, getTwist, ALL18);
  T.flip = buildMoveTable(N_FLIP, setFlip, getFlip, ALL18);
  T.slice = buildMoveTable(N_FRTOBR, setSlice, getSlice, ALL18);
  T.corner6 = buildMoveTable(N_CORNER6, setCorner6, getCorner6, ALL18);
  T.edge3a = buildMoveTable(N_EDGE3, (c, v) => setEdge3(c, [0, 1, 2], v), (c) => getEdge3(c, [0, 1, 2]), ALL18);
  T.edge3b = buildMoveTable(N_EDGE3, (c, v) => setEdge3(c, [3, 4, 5], v), (c) => getEdge3(c, [3, 4, 5]), ALL18);
  T.edge6 = buildMoveTable(N_EDGE6, setEdge6, getEdge6, MOVES2);
  T.sliceP = buildMoveTable(N_SLICEP, setSlicePerm, getSlicePerm, MOVES2);

  // Slice-position transition (independent of the slice permutation): from the
  // slice move table's perm-0 rows.
  T.slicePos = new Uint16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) T.slicePos[s * 18 + m] = (T.slice[(s * 24) * 18 + m] / 24) | 0;
  }

  // Phase-1 pruning: (flip, slice) and (twist, slice).
  T.p1f = bfsPrune(N_FLIP * N_SLICE, ALL18, (s, m) => {
    const flip = (s / N_SLICE) | 0;
    const slice = s % N_SLICE;
    return T.flip[flip * 18 + m] * N_SLICE + T.slicePos[slice * 18 + m];
  });
  T.p1t = bfsPrune(N_TWIST * N_SLICE, ALL18, (s, m) => {
    const twist = (s / N_SLICE) | 0;
    const slice = s % N_SLICE;
    return T.twist[twist * 18 + m] * N_SLICE + T.slicePos[slice * 18 + m];
  });
  // Phase-2 pruning: (edge6, slicePerm, parity) and (corner6, slicePerm, parity).
  T.p2a = bfsPrune(N_EDGE6 * N_SLICEP * 2, MOVES2, (s, m) => {
    const par = s % 2;
    const sp = ((s / 2) | 0) % N_SLICEP;
    const u = ((s / 2 / N_SLICEP) | 0);
    return (T.edge6[u * 18 + m] * N_SLICEP + T.sliceP[sp * 18 + m]) * 2 + (par ^ PARITY_MOVE[m]);
  });
  T.p2b = bfsPrune(N_CORNER6 * N_SLICEP * 2, MOVES2, (s, m) => {
    const par = s % 2;
    const sp = ((s / 2) | 0) % N_SLICEP;
    const c6 = ((s / 2 / N_SLICEP) | 0);
    return (T.corner6[c6 * 18 + m] * N_SLICEP + T.sliceP[sp * 18 + m]) * 2 + (par ^ PARITY_MOVE[m]);
  });
  T.ready = true;
}

// ---------------------------------------------------------------------------
// Move-order pruning: after a move of face `last`, the next face is never the
// same face, and opposite faces come only in the order U D, R L, F B (UD and
// DU reach the same state, so one order suffices). `last` 6 means "no move yet".
// ---------------------------------------------------------------------------

const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)),
);

// ---------------------------------------------------------------------------
// Search. A search context S carries the node counter (the only budget —
// deterministic), the best solution so far, and the current path.
// ---------------------------------------------------------------------------

function dist1(flip, twist, slice) {
  const a = T.p1f[flip * N_SLICE + slice];
  const b = T.p1t[twist * N_SLICE + slice];
  return a > b ? a : b;
}
function dist2(u, c6, sp, par) {
  const a = T.p2a[(u * N_SLICEP + sp) * 2 + par];
  const b = T.p2b[(c6 * N_SLICEP + sp) * 2 + par];
  return a > b ? a : b;
}

/** Merges the edge3a/edge3b coordinates into the edge6 coordinate (edges UR..DF). */
function mergeEdge6(u3a, u3b) {
  const posA = combUnrank((u3a / 6) | 0, 12, 3);
  const ordA = permUnrank(u3a % 6, 3);
  const posB = combUnrank((u3b / 6) | 0, 12, 3);
  const ordB = permUnrank(u3b % 6, 3);
  const slot = new Array(12).fill(-1);
  for (let j = 0; j < 3; j++) slot[posA[j]] = ordA[j];
  for (let j = 0; j < 3; j++) slot[posB[j]] = 3 + ordB[j];
  const pos = [];
  const seq = [];
  for (let s = 0; s < 8; s++) {
    if (slot[s] >= 0 && slot[s] <= 5) { pos.push(s); seq.push(slot[s]); }
  }
  return combRank(pos) * 720 + permRank(seq);
}

/** Phase-2 depth-first search for a solution of exactly `togo` moves. */
function phase2(S, depth, togo, u, c6, sp, par, last) {
  if (++S.nodes > S.budget) { S.stop = true; return false; }
  const h = dist2(u, c6, sp, par);
  if (togo === 0) return h === 0;
  if (h > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path[depth] = m;
    if (phase2(S, depth + 1, togo - 1, T.edge6[u * 18 + m], T.corner6[c6 * 18 + m], T.sliceP[sp * 18 + m], par ^ PARITY_MOVE[m], (m / 3) | 0)) return true;
    if (S.stop) return false;
  }
  return false;
}

/** Runs phase 2 for one phase-1 solution of length d1. */
function startPhase2(S, d1, c6, frtobr, u3a, u3b, par) {
  const u = mergeEdge6(u3a, u3b);
  const sp = frtobr % N_SLICEP;
  const last = d1 === 0 ? 6 : (S.path[d1 - 1] / 3) | 0;
  const d2min = dist2(u, c6, sp, par);
  for (let d2 = d2min; d1 + d2 < S.bestLen; d2++) {
    if (phase2(S, d1, d2, u, c6, sp, par, last)) {
      S.best = Array.from(S.path.subarray(0, d1 + d2));
      S.bestLen = d1 + d2;
      if (S.firstOnly) S.stop = true;
      return;
    }
    if (S.stop) return;
  }
}

/** Phase-1 iterative-deepening search to depth `togo`. */
function phase1(S, depth, togo, flip, twist, frtobr, c6, u3a, u3b, par, last) {
  if (++S.nodes > S.budget) { S.stop = true; return; }
  const slice = (frtobr / N_SLICEP) | 0;
  if (togo === 0) {
    if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[S.path[depth - 1]])) {
      startPhase2(S, depth, c6, frtobr, u3a, u3b, par);
    }
    return;
  }
  if (dist1(flip, twist, slice) > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path[depth] = m;
    phase1(
      S, depth + 1, togo - 1,
      T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[frtobr * 18 + m],
      T.corner6[c6 * 18 + m], T.edge3a[u3a * 18 + m], T.edge3b[u3b * 18 + m],
      par ^ PARITY_MOVE[m], (m / 3) | 0,
    );
    if (S.stop) return;
  }
}

/** Initial coordinates of a cube. */
function initialCoords(c) {
  return {
    flip: getFlip(c),
    twist: getTwist(c),
    frtobr: getSlice(c),
    c6: getCorner6(c),
    u3a: getEdge3(c, [0, 1, 2]),
    u3b: getEdge3(c, [3, 4, 5]),
    par: cornerParity(c),
  };
}

/**
 * Solves one orientation of a cube with at most `budget` nodes, sharing the
 * search context S (whose bestLen bounds the search). Returns the best moves
 * found in this orientation, or null.
 */
function solveOriented(S, coords, budget) {
  const cap = S.nodes + budget;
  const saved = S.budget;
  S.budget = cap;
  S.stop = false;
  S.best = null;
  for (let d1 = 0; d1 < S.bestLen && !S.stop; d1++) {
    phase1(S, 0, d1, coords.flip, coords.twist, coords.frtobr, coords.c6, coords.u3a, coords.u3b, coords.par, 6);
  }
  const found = S.best;
  S.budget = saved;
  S.stop = false;
  return found;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations. A rotation is a 3x3 signed permutation matrix with
// determinant +1, acting on facelet positions and normals. Rotating the cube
// and relabelling colours so the centres match again gives a cube whose
// solutions map back through the inverse face permutation.
// ---------------------------------------------------------------------------

const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FLET_POS = [];
const FLET_NRM = [];
for (let face = 0; face < 6; face++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let p;
      if (face === 0) p = [c - 1, 1, r - 1];
      else if (face === 1) p = [1, 1 - r, 1 - c];
      else if (face === 2) p = [c - 1, 1 - r, 1];
      else if (face === 3) p = [c - 1, -1, 1 - r];
      else if (face === 4) p = [-1, 1 - r, c - 1];
      else p = [1 - c, 1 - r, -1];
      FLET_POS.push(p);
      FLET_NRM.push(FACE_NORMALS[face]);
    }
  }
}
const FLET_KEY = new Map();
for (let i = 0; i < 54; i++) FLET_KEY.set(FLET_POS[i] + '|' + FLET_NRM[i], i);

function matVec(M, v) {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

/** All 24 rotations, identity first. Each: {to, invFace}. */
function buildRotations() {
  const rots = [];
  const seen = new Set();
  const axes = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const signs = [[1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1], [-1, 1, 1], [-1, 1, -1], [-1, -1, 1], [-1, -1, -1]];
  for (const p of axes) {
    let inv = 0;
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) if (p[a] > p[b]) inv++;
    const psign = inv % 2 === 0 ? 1 : -1;
    for (const s of signs) {
      if (psign * s[0] * s[1] * s[2] !== 1) continue;
      const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let row = 0; row < 3; row++) M[row * 3 + p[row]] = s[row];
      const key = M.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const to = new Array(54);
      for (let i = 0; i < 54; i++) {
        const np = matVec(M, FLET_POS[i]);
        const nn = matVec(M, FLET_NRM[i]);
        to[i] = FLET_KEY.get(np + '|' + nn);
      }
      // invFace[f2]: the original face whose normal M sends to f2's normal.
      const invFace = new Array(6);
      for (let f2 = 0; f2 < 6; f2++) {
        const n2 = FACE_NORMALS[f2];
        const orig = [
          M[0] * n2[0] + M[3] * n2[1] + M[6] * n2[2],
          M[1] * n2[0] + M[4] * n2[1] + M[7] * n2[2],
          M[2] * n2[0] + M[5] * n2[1] + M[8] * n2[2],
        ];
        invFace[f2] = FACE_NORMALS.findIndex((n) => n[0] === orig[0] && n[1] === orig[1] && n[2] === orig[2]);
      }
      rots.push({ to, invFace });
    }
  }
  rots.sort((a, b) => (a.to.every((v, i) => v === i) ? 0 : 1) - (b.to.every((v, i) => v === i) ? 0 : 1));
  return rots;
}

/**
 * The facelet string of the cube rotated by `rot`, with colours relabelled so
 * the centres match their faces again (a rotation moves centres; relabelling
 * restores the frame). Solving this string and mapping the moves back through
 * invFace solves the original cube.
 */
function rotateString(s, rot) {
  const moved = new Array(54);
  for (let i = 0; i < 54; i++) moved[rot.to[i]] = s[i];
  // Colour map: the colour now on face g's centre is renamed to g.
  const cmap = {};
  for (let g = 0; g < 6; g++) cmap[moved[9 * g + 4]] = FACES[g];
  return moved.map((ch) => cmap[ch]).join('');
}

// ---------------------------------------------------------------------------
// Driver.
// ---------------------------------------------------------------------------

/** Total node budget for the whole set (10 cubes); split across cubes, with
 * leftover flowing to later cubes. Calibrated so a run stays well under the
 * 60-second wall on one CPU (about 20 s at ~25M nodes/s, tables included). */
const TOTAL_NODES = 400000000;
/** Stop trying new orientations once a solution this short is found. */
const GOOD_ENOUGH = 16;
/** How many whole-cube orientations to try per cube (each gets an equal
 * slice of the cube's budget). Trying all 24 orientations matters: the
 * first solution a two-phase search finds depends strongly on the U/D axis,
 * and the best of 24 cheap searches beats one deep search on most cubes. */
const ORIENTATIONS = 24;

function solveCube(cube, facelets, budget) {
  const S = { nodes: 0, budget: Infinity, stop: false, best: null, bestLen: 23, firstOnly: false, path: new Int8Array(64) };
  const rots = buildRotations();
  let best = null;
  let remaining = budget;
  for (let k = 0; k < Math.min(rots.length, ORIENTATIONS); k++) {
    if (remaining <= 0) break;
    if (S.bestLen <= GOOD_ENOUGH) break;
    const rot = rots[k];
    const rs = k === 0 ? facelets : rotateString(facelets, rot);
    const rc = fromFacelets(rs);
    if (rc === null) continue;
    const coords = initialCoords(rc);
    const slice = Math.min(remaining, Math.floor(budget / ORIENTATIONS));
    const found = solveOriented(S, coords, Math.max(1, slice));
    remaining = budget - S.nodes;
    if (found !== null) {
      const mapped = found.map((m) => rot.invFace[(m / 3) | 0] * 3 + (m % 3));
      if (best === null || mapped.length < best.length) best = mapped;
    }
  }
  // Safety net: if no orientation found anything (budget starvation), take the
  // first solution the search finds, like the classic solver does.
  if (best === null) {
    S.firstOnly = true;
    S.bestLen = 23;
    const coords = initialCoords(cube);
    const found = solveOriented(S, coords, 3000000);
    if (found !== null) best = found;
  }
  return { moves: best, nodes: S.nodes };
}

function main() {
  buildTables();
  const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(IN).sort();
  let pool = TOTAL_NODES;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const budget = Math.max(200000, Math.floor(pool / (ids.length - i)));
    const { moves, nodes } = solveCube(cube, facelets, budget);
    pool -= nodes;
    if (moves === null) throw new Error(`no solution found for ${id}`);
    // Internal check: the moves must solve this cube. (The kit's checker is
    // the final word; this guards against a search bug, not a model bug.)
    const check = fromFacelets(facelets);
    for (const m of moves) applyMove(check, m);
    if (!isSolved(check)) throw new Error(`internal check failed for ${id}`);
    mkdirSync(join(OUT, id), { recursive: true });
    writeFileSync(join(OUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
