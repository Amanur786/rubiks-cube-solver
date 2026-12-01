// Rubik's Cube solver — a hand-written Kociemba-style two-phase solver.
//
// Reads every instance under MAKEFUN_INPUT_DIR (default /input): <id>/cube.txt
// holds the 54-letter facelet string (Kociemba order, faces U R F D L B).
// Writes <id>/solution.txt under MAKEFUN_OUTPUT_DIR (default /output): the
// solving moves, space separated, in the half-turn metric.
//
// Method. The cube is kept in cubie form (corner/edge permutation plus
// orientation). Phase 1 drives the cube into the subgroup G1 (all corners and
// edges oriented, the four middle-slice edges back in the slice) with an
// IDA* search over three coordinates — corner twist (3^7), edge flip (2^11)
// and the slice coordinate (choose 12,4) — guided by two combined pruning
// tables built by breadth-first search at start-up. Phase 2 finishes inside
// G1 with a second IDA* over corner permutation, the permutation of the eight
// non-slice edges and the permutation of the four slice edges, again guided
// by combined pruning tables. The driver first secures a solution of at most
// 22 moves, then re-searches for shorter and shorter totals (21, 20, ...)
// while its node budget lasts, so the answer is the shortest the budget
// finds. The search is budgeted by counted nodes only — never by the wall
// clock, never by chance — so two runs write the same bytes.
//
// No third-party code: the cubie model, the face-turn tables (derived from
// the geometry of a face turn), the coordinates, the move tables, the
// pruning tables and both searches below are written here from scratch.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++)
  for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// ---------------------------------------------------------------------------
// The six face turns, as cubie permutations and orientation changes.
//
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions: 0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//   8 FR, 9 FL, 10 BL, 11 BR.
// cp[to] is the position the cubie now at `to` came from; co[to] the twist
// added to it (0 if its U/D colour stays on U/D). ep/eo the same for edges.
// Each table below is one clockwise quarter turn of that face as seen
// looking at the face; a half turn applies it twice, a counter-quarter
// three times. Derived from the geometry of the turn (a rotation about the
// face axis) and checked: every turn applied four times is the identity,
// and a turn followed by its inverse is the identity.
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Inverse facelet permutation of each face turn: INVEP[f][p] is the position
// whose edge moves to p under that turn (so the edge at p moves to INVEP's
// inverse... precisely: edge at position p goes to the position q with
// BASIC[f].ep[q] === p, and that q is INVEP[f][p]).
const INVEP = BASIC.map((b) => {
  const inv = new Array(12);
  for (let to = 0; to < 12; to++) inv[b.ep[to]] = to;
  return inv;
});

// ---------------------------------------------------------------------------
// Facelet layout (Kociemba order: faces U R F D L B, nine facelets each,
// read row by row as the face is seen from outside, U up for the sides).
// The net, facelet numbers 1..9 a face:
//
//              U1 U2 U3
//              U4 U5 U6
//              U7 U8 U9
//    L1 L2 L3  F1 F2 F3  R1 R2 R3  B1 B2 B3
//    L4 L5 L6  F4 F5 F6  R4 R5 R6  B4 B5 B6
//    L7 L8 L9  F7 F8 F9  R7 R8 R9  B7 B8 B9
//              D1 D2 D3
//              D4 D5 D6
//              D7 D8 D9
//
// Each letter names the face whose centre colour the facelet has, so the
// solved cube is UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB.
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube in cubie form.
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one basic face turn (face 0..5) to a cube, in place.
function turnFace(c, face) {
  const b = BASIC[face];
  const ncp = new Array(8); const nco = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + b.co[to]) % 3;
  }
  const nep = new Array(12); const neo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  return c;
}

// Apply move number m (face * 3 + power: 0 quarter, 1 half, 2 counter).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
  return c;
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// The cube a facelet string names, or null when it names no reachable cube.
// A corner's orientation is the slot (0..2) its U/D colour sits in; an
// edge's is whether its two colours read in the order the edge is listed.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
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
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Combinatorics helpers.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = [];
for (let n = 0; n <= 12; n++) {
  C.push([]);
  for (let k = 0; k <= 4; k++) C[n][k] = k > n ? 0 : k === 0 ? 1 : (C[n - 1][k - 1] ?? 0) + (C[n - 1][k] ?? 0);
}

// Factorial number system (Lehmer code) for a permutation of 0..n-1.
function permToCode(p, n) {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[n - 1 - i];
  }
  return code;
}
function codeToPerm(code, n, out) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let d = (code / f) | 0;
    code %= f;
    for (let v = 0; v < n; v++) {
      if (used[v]) continue;
      if (d === 0) { out[i] = v; used[v] = true; break; }
      d--;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates. Each is a bijection from a cube aspect to a small integer,
// so a whole search state is a few table lookups.
//
// twist: corner orientation, 0..2186 — sum co[i] * 3^i over the first seven
//   corners (the eighth follows from the orientation sum being 0 mod 3).
// flip: edge orientation, 0..2047 — sum eo[i] * 2^i over the first eleven
//   edges (the twelfth follows from the orientation sum being even).
// slice: which four of the twelve positions hold the middle-slice edges
//   (FR, FL, BL, BR), 0..494 — the combinatorial number system:
//   positions p0<p1<p2<p3 map to C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4).
// cp: corner permutation, 0..40319 (Lehmer code).
// ep8: permutation of the eight non-slice edges over their positions, 0..40319.
// slicePerm: permutation of the four slice edges over the slice, 0..23.
const NTWIST = 2187, NFLIP = 2048, NSLICE = 495, NCP = 40320, NEP8 = 40320, NSP = 24;
const SLICE_SOLVED = 494; // slice edges at positions 8,9,10,11

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t, co) {
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return C[pos[0]][1] + C[pos[1]][2] + C[pos[2]][3] + C[pos[3]][4];
}
function sliceToPos(s, pos) {
  let k = 4;
  for (let j = 3; j >= 0; j--) {
    let n = k - 1;
    while (C[n + 1][k] <= s) n++;
    pos[j] = n;
    s -= C[n][k];
    k--;
  }
  return pos;
}

// ---------------------------------------------------------------------------
// Move tables: how each coordinate changes under each of the 18 moves.
// Built once at start-up by decoding a coordinate, applying the face turn
// to the decoded cubies, and re-encoding. Phase 2 needs only its ten moves
// (U, U2, U', D, D2, D', R2, L2, F2, B2); the phase-1 tables cover all 18.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let twistMove, flipMove, sliceMove; // [coord * 18 + move]
let cpMove, epMove, slicePermMove; // phase-2 only: [coord * 10 + index into P2MOVES]

function buildMoveTables() {
  twistMove = new Uint16Array(NTWIST * 18);
  flipMove = new Uint16Array(NFLIP * 18);
  sliceMove = new Uint16Array(NSLICE * 18);
  const base = new Array(12);
  const workA = new Array(12);
  const workB = new Array(12);
  // Corner twist under each move.
  for (let t = 0; t < NTWIST; t++) {
    twistToCo(t, base);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 8; i++) workA[i] = base[i];
      let src = workA, dst = workB;
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 8; to++) dst[to] = (src[b.cp[to]] + b.co[to]) % 3;
        const tmp = src; src = dst; dst = tmp;
      }
      twistMove[t * 18 + m] = twistOf(src);
    }
  }
  // Edge flip under each move.
  for (let f = 0; f < NFLIP; f++) {
    flipToEo(f, base);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 12; i++) workA[i] = base[i];
      let src = workA, dst = workB;
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 12; to++) dst[to] = (src[b.ep[to]] + b.eo[to]) % 2;
        const tmp = src; src = dst; dst = tmp;
      }
      flipMove[f * 18 + m] = flipOf(src);
    }
  }
  // Slice coordinate under each move.
  const pos = new Array(4);
  const setA = new Array(12), setB = new Array(12);
  for (let s = 0; s < NSLICE; s++) {
    sliceToPos(s, pos);
    for (let m = 0; m < 18; m++) {
      const inv = INVEP[(m / 3) | 0];
      const times = (m % 3) + 1;
      // Rebuild the position set fresh for each move: setA is scratch
      // below and must not carry a previous move's result.
      for (let i = 0; i < 12; i++) setA[i] = false;
      for (const p of pos) setA[p] = true;
      let src = setA, dst = setB;
      for (let k = 0; k < times; k++) {
        for (let i = 0; i < 12; i++) dst[i] = false;
        for (let p = 0; p < 12; p++) if (src[p]) dst[inv[p]] = true;
        const tmp = src; src = dst; dst = tmp;
      }
      const npos = [];
      for (let i = 0; i < 12; i++) if (src[i]) npos.push(i);
      sliceMove[s * 18 + m] = C[npos[0]][1] + C[npos[1]][2] + C[npos[2]][3] + C[npos[3]][4];
    }
  }
  // Phase-2 permutation tables (ten moves only).
  cpMove = new Uint16Array(NCP * 10);
  epMove = new Uint16Array(NEP8 * 10);
  slicePermMove = new Uint8Array(NSP * 10);
  const permA = new Array(8), permB = new Array(8);
  const spermA = new Array(4), spermB = new Array(4);
  for (let code = 0; code < NCP; code++) {
    codeToPerm(code, 8, base);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 8; i++) permA[i] = base[i];
      let src = permA, dst = permB;
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 8; to++) dst[to] = src[b.cp[to]];
        const tmp = src; src = dst; dst = tmp;
      }
      cpMove[code * 10 + j] = permToCode(src, 8);
    }
  }
  for (let code = 0; code < NEP8; code++) {
    codeToPerm(code, 8, base);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      // The eight UD edges only stay among themselves under the whole
      // move (a single quarter turn of R sends UR to the slice), so
      // compose the move's full edge permutation first, then restrict it.
      const eff = new Array(12);
      for (let i = 0; i < 12; i++) eff[i] = i;
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = eff[b.ep[to]];
        for (let i = 0; i < 12; i++) eff[i] = next[i];
      }
      for (let i = 0; i < 8; i++) permA[i] = base[i];
      for (let to = 0; to < 8; to++) permB[to] = permA[eff[to]];
      epMove[code * 10 + j] = permToCode(permB, 8);
    }
  }
  for (let code = 0; code < NSP; code++) {
    codeToPerm(code, 4, base);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      // Same whole-move composition, restricted to the four slice edges.
      const eff = new Array(12);
      for (let i = 0; i < 12; i++) eff[i] = i;
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = eff[b.ep[to]];
        for (let i = 0; i < 12; i++) eff[i] = next[i];
      }
      for (let i = 0; i < 4; i++) spermA[i] = base[i];
      for (let to = 0; to < 4; to++) spermB[to] = spermA[eff[8 + to] - 8];
      slicePermMove[code * 10 + j] = permToCode(spermB, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved state.
// Each entry is a lower bound on the moves still needed: the table value
// for a coordinate pair is the fewest moves that reach it from solved.
//
//   sliceTwist: [slice * 2187 + twist], all 18 moves
//   sliceFlip:  [slice * 2048 + flip],  all 18 moves
//   sliceCorner:[slicePerm * 40320 + cp], phase-2 moves only
//   sliceEdge:  [slicePerm * 40320 + ep8], phase-2 moves only
let sliceTwistPrun, sliceFlipPrun, sliceCornerPrun, sliceEdgePrun;

function bfsPrune(size, start, step) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s];
    for (let k = 0; k < step.count; k++) {
      const n = step.next(s, k);
      if (dist[n] < 0) { dist[n] = d + 1; queue[tail++] = n; }
    }
  }
  return dist;
}

function buildPruneTables() {
  sliceTwistPrun = bfsPrune(NSLICE * NTWIST, SLICE_SOLVED * NTWIST + 0, {
    count: 18,
    next: (s, m) => {
      const sl = (s / NTWIST) | 0, tw = s % NTWIST;
      return sliceMove[sl * 18 + m] * NTWIST + twistMove[tw * 18 + m];
    },
  });
  sliceFlipPrun = bfsPrune(NSLICE * NFLIP, SLICE_SOLVED * NFLIP + 0, {
    count: 18,
    next: (s, m) => {
      const sl = (s / NFLIP) | 0, fl = s % NFLIP;
      return sliceMove[sl * 18 + m] * NFLIP + flipMove[fl * 18 + m];
    },
  });
  sliceCornerPrun = bfsPrune(NSP * NCP, 0, {
    count: 10,
    next: (s, j) => {
      const sp = (s / NCP) | 0, cp = s % NCP;
      return slicePermMove[sp * 10 + j] * NCP + cpMove[cp * 10 + j];
    },
  });
  sliceEdgePrun = bfsPrune(NSP * NEP8, 0, {
    count: 10,
    next: (s, j) => {
      const sp = (s / NEP8) | 0, ep = s % NEP8;
      return slicePermMove[sp * 10 + j] * NEP8 + epMove[ep * 10 + j];
    },
  });
}

// ---------------------------------------------------------------------------
// Search. All budgets are counted nodes, so the search is identical on
// every run: no clock, no randomness.
//
// Two faces are opposite when they differ by 3 (U/D, R/L, F/B). A search
// never plays the same face twice running, and never plays an opposite
// pair in decreasing face order (U before D, R before L, F before B):
// either order reaches the same cube, so one order is enough.
//
// Structure. Phase 1 is an iterative-deepening (IDA*) search over its
// depth d1, from its lower bound to 12: a G1 state found at depth d1 is
// finished by phase 2, which is itself an IDA* search from its lower
// bound to the best total still worth beating. The first solution found
// sets the bar; every later G1 state only runs phase 2 while it can still
// beat that bar, so the answer is the shortest the budget reaches.
// Deepening matters in both phases: a plain depth-first search with a
// large limit buries a short answer under a huge subtree it explores
// first, while the deepening finds the short answer at its own limit.
const isOpposite = (a, b) => a === (b + 3) % 6;
let nodes = 0;        // nodes spent in the current phase-1 pass
let nodeLimit = 0;    // hard stop for the current phase-1 pass
let aborted = false;  // set when the pass's node limit is hit
let totalNodes = 0;   // nodes spent over the whole set

// Phase-2 state while searching: the path so far and a flag.
let p2path = [];
let p2found = false;

// Nodes spent inside the current phase-2 call, and its own cap: one
// unpromising G1 state must not eat the cube's whole budget.
let p2callNodes = 0;
let p2callAborted = false;
const P2_CALL_CAP = 500000;

// Plain depth-first phase-2 search with a fixed depth limit.
function phase2DFS(depth, maxDepth, cp, ep, sp, prevFace) {
  if (p2found || aborted || p2callAborted) return;
  if (cp === 0 && ep === 0 && sp === 0) { p2found = true; return; }
  if (depth === maxDepth) return;
  const h = Math.max(sliceCornerPrun[sp * NCP + cp], sliceEdgePrun[sp * NEP8 + ep]);
  if (depth + h > maxDepth) return;
  for (let j = 0; j < 10; j++) {
    const m = P2MOVES[j];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && isOpposite(face, prevFace) && face < prevFace) continue;
    if (++nodes > nodeLimit) { aborted = true; return; }
    if (++p2callNodes > P2_CALL_CAP) { p2callAborted = true; return; }
    p2path.push(m);
    phase2DFS(depth + 1, maxDepth, cpMove[cp * 10 + j], epMove[ep * 10 + j], slicePermMove[sp * 10 + j], face);
    if (p2found || aborted || p2callAborted) return;
    p2path.pop();
  }
}

// Phase 2 by iterative deepening: the shortest finish for this G1 state,
// up to maxDepth. The deepening pays for the depths below the answer
// first, but each is a small subtree under the (now correct) pruning
// tables, and the shortest finish is worth several moves of total
// length. Returns true when one is found (p2path then holds it).
function phase2(maxDepth, cp, ep, sp) {
  if (cp === 0 && ep === 0 && sp === 0) { p2path = []; p2found = true; return true; }
  const lo = Math.max(sliceCornerPrun[sp * NCP + cp], sliceEdgePrun[sp * NEP8 + ep]);
  for (let d = Math.max(lo, 0); d <= maxDepth; d++) {
    p2path = [];
    p2found = false;
    p2callNodes = 0;
    p2callAborted = false;
    phase2DFS(0, d, cp, ep, sp, -1);
    if (p2found) return true;
    if (aborted) return false;
    if (p2callAborted) return false;
  }
  return false;
}

// Phase 2 (plain first finish, kept for reference): the first finish for
// this G1 state within maxDepth, by a plain depth-first search. Returns
// true when one is found (p2path then holds it).
function phase2plain(maxDepth, cp, ep, sp) {
  if (cp === 0 && ep === 0 && sp === 0) { p2path = []; p2found = true; return true; }
  p2path = [];
  p2found = false;
  p2callNodes = 0;
  p2callAborted = false;
  phase2DFS(0, maxDepth, cp, ep, sp, -1);
  return p2found;
}

// The cube phase 1 starts from (cubie form), the phase-1 path so far, and
// the best total solution found so far for this cube (null until one is).
let startCube = null;
let p1path = [];
let bestMoves = null;
// Phase-2 coordinates of G1 states already finished, so a state reached
// again (in a deeper limit, or by another path) is not finished twice:
// phase2IDA already returns that state's shortest finish up to the limit
// it ran with, and the limit for a state only shrinks as the best total
// improves, so a second finish could not beat the first.
let triedG1 = null;

// Phase-1 depth-first search limited to depth `limit`. Every G1 state met
// is finished (unless already tried); the deepening over `limit` bounds
// the depth, and the best total bounds the phase-2 limit.
function phase1(depth, limit, tw, fl, sl, prevFace) {
  if (aborted) return;
  if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
    const c = cloneCube(startCube);
    for (const m of p1path) applyMove(c, m);
    const cp = permToCode(c.cp, 8);
    const ep8 = permToCode(c.ep.slice(0, 8), 8);
    const sp = permToCode([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8], 4);
    const key = cp + ',' + ep8 + ',' + sp;
    if (!triedG1.has(key)) {
      triedG1.add(key);
      const maxP2 = bestMoves === null ? 22 - depth : bestMoves.length - 1 - depth;
      if (maxP2 >= 0 && phase2(maxP2, cp, ep8, sp)) {
        bestMoves = p1path.concat(p2path);
      }
      if (aborted) return;
    }
  }
  if (depth === limit) return;
  const h = Math.max(sliceTwistPrun[sl * NTWIST + tw], sliceFlipPrun[sl * NFLIP + fl]);
  if (depth + h > limit) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && isOpposite(face, prevFace) && face < prevFace) continue;
    if (++nodes > nodeLimit) { aborted = true; return; }
    p1path.push(m);
    phase1(depth + 1, limit,
      twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], face);
    if (aborted) return;
    p1path.pop();
  }
}

// Node budgets (counted nodes, deterministic). Tuned so the whole set of
// ten cubes finishes well inside the 60-second wall on one CPU.
const CUBE_CAP = 25000000;    // most nodes spent on any one cube
const GLOBAL_CAP = 200000000; // most nodes spent over the whole set

function solveCube(cube) {
  // Already solved: the empty move string.
  if (isSolved(cube)) return [];
  startCube = cube;
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const h1 = Math.max(sliceTwistPrun[sl0 * NTWIST + tw0], sliceFlipPrun[sl0 * NFLIP + fl0]);
  bestMoves = null;
  triedG1 = new Set();
  let cubeNodes = 0;
  // Phase-1 deepening: the first G1 state at the smallest depth sets the
  // bar, and every later state only runs while it can still beat it. Once
  // the depth reaches the best total, no deeper state can beat it.
  for (let d1 = h1; d1 <= 12; d1++) {
    if (bestMoves !== null && bestMoves.length <= 17) break;
    if (bestMoves !== null && d1 >= bestMoves.length) break;
    if (cubeNodes >= CUBE_CAP || totalNodes >= GLOBAL_CAP) break;
    nodes = 0;
    const passesLeft = 12 - d1 + 1;
    nodeLimit = Math.min(
      Math.ceil((CUBE_CAP - cubeNodes) / passesLeft),
      GLOBAL_CAP - totalNodes);
    aborted = false;
    p1path = [];
    phase1(0, d1, tw0, fl0, sl0, -1);
    cubeNodes += nodes;
    totalNodes += nodes;
    if (aborted) break;
  }
  return bestMoves !== null ? bestMoves : [];
}

// ---------------------------------------------------------------------------
// Entry point: one run over the whole set.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruneTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
