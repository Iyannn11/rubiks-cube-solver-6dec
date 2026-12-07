// Rubik's Cube solver: two-phase (Kociemba) search, written from scratch.
// Node 22, stdlib only. Deterministic: every budget is a node count, never
// the wall clock (the program never reads the time or any randomness).
// One run answers all 10 instances in /input, writing /output/<id>/solution.txt.
//
// Method
// ------
// Cubie model (corner perm/orient, edge perm/orient). Phase 1 drives the cube
// into the subgroup G1 (all corners and edges oriented, UD-slice edges in the
// slice) with an IDA* search guided by pruning tables built at runtime by BFS:
// twist (2187), flip x slice (2048 x 495) and twist x slice (2187 x 495).
// Every G1 state reached at a phase-1 depth is collected, ranked by its
// phase-2 heuristic, and the most promising are finished inside G1 with a
// second IDA* guided by corner-perm x slice-perm (40320 x 24) and UD-edge
// perm (40320) tables. Move counts are in the half-turn metric.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- tuning ----------
// Revised 7 Dec (independent revision): budgets raised — the original run
// used only ~7 s of the 60 s wall and 3.7–6.3M of the 10M node cap per cube,
// leaving real score on the table. NODE_CAP is kept at 30M (observed max
// 18.8M/cube at these settings) to bound worst-case wall time.
const NODE_CAP = 30000000; // node budget per cube (phase 1 + phase 2 together)
const P1_DEPTH_CAP = 15000000; // phase-1 nodes per phase-1 depth (partial collection kept)
const P2_DEPTH_CAP = 15000000; // phase-2 nodes per phase-1 depth
const STATES_CAP = 80000; // G1 states collected per phase-1 depth
const CAND_CAP = 30000; // candidates tried per phase-1 depth, best heuristic first
const TRIES = 12000; // max phase-2 attempts per phase-1 depth
const P2_NODES = 120000; // node budget per phase-2 depth attempt
const P2_MAX = 20; // longest phase-2 search
const P1_MAX = 12; // deepest phase-1 search
const PAR_MIN = 14; // lowest possible par; a solution this short cannot be beaten

// ---------- cube model: corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR ----------
const FACES = 'URFDLB';
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

// The six clockwise quarter turns, as cubie permutations and orientation deltas.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves: move m = face * 3 + power, power 0 quarter, 1 half, 2 counter-quarter.
const MCP = [], MCO = [], MEP = [], MEO = [];
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0, times = (m % 3) + 1;
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < times; k++) {
    const B = BASIC[f];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[B.cp[i]]; nco[i] = (co[B.cp[i]] + B.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[B.ep[i]]; neo[i] = (eo[B.ep[i]] + B.eo[i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  MCP.push(cp); MCO.push(co); MEP.push(ep); MEO.push(eo);
}

// G1 moves (inside the subgroup): U U2 U' D D2 D' R2 L2 F2 B2.
const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------- facelet string (Kociemba order U,R,F,D,L,B) -> cubie ----------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function applyMove(cp, co, ep, eo, m) {
  const a = MCP[m], b = MCO[m], c = MEP[m], d = MEO[m];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[a[i]]; nco[i] = (co[a[i]] + b[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[c[i]]; neo[i] = (eo[c[i]] + d[i]) % 2; }
  return [ncp, nco, nep, neo];
}

// ---------- coordinates ----------
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = [];
for (let n = 0; n <= 12; n++) {
  C[n] = new Array(13).fill(0);
  C[n][0] = 1;
  if (n > 0) C[n][n] = 1;
  for (let k = 1; k < n; k++) C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
}

const twistOf = (co) => { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 0; i < 11; i++) t += eo[i] << i; return t; };
function sliceOf(ep) {
  let idx = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { k++; idx += C[i][k]; }
  return idx;
}
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function unperm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i], q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}
const cpIdxOf = (cp) => permIndex(cp, 8);
const spIdxOf = (ep) => permIndex([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
const ep8IdxOf = (ep) => permIndex(ep.slice(0, 8), 8);

// Slice index -> the 4 slots holding slice edges (combinatorial number system).
function slicePositions(s) {
  const pos = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (p + 1 <= 11 && C[p + 1][k] <= rem) p++;
    pos.unshift(p);
    rem -= C[p][k];
  }
  return pos;
}

// ---------- coordinate move tables (built once, by applying moves to
// representative cubies) ----------
const TWIST_N = 2187, FLIP_N = 2048, SLICE_N = 495;
const CP_N = 40320, SP_N = 24, EP8_N = 40320;
const twistMove = new Int32Array(TWIST_N * 18);
const flipMove = new Int32Array(FLIP_N * 18);
const sliceMove = new Int32Array(SLICE_N * 18);
const cpMove = new Int32Array(CP_N * 10);
const spMove = new Int32Array(SP_N * 10);
const ep8Move = new Int32Array(EP8_N * 10);

function buildMoveTables() {
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const z8 = [0, 0, 0, 0, 0, 0, 0, 0];
  const z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < TWIST_N; t++) {
    const co = new Array(8);
    let sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = ((t / POW3[i]) | 0) % 3; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const a = MCP[m], b = MCO[m];
      let nt = 0;
      for (let i = 0; i < 7; i++) nt += ((co[a[i]] + b[i]) % 3) * POW3[i];
      twistMove[t * 18 + m] = nt;
    }
  }
  for (let f = 0; f < FLIP_N; f++) {
    const eo = new Array(12);
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; sum += eo[i]; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const a = MEP[m], b = MEO[m];
      let nf = 0;
      for (let i = 0; i < 11; i++) nf += ((eo[a[i]] + b[i]) % 2) << i;
      flipMove[f * 18 + m] = nf;
    }
  }
  for (let s = 0; s < SLICE_N; s++) {
    const pos = slicePositions(s);
    const ep = new Array(12);
    const isSlice = new Array(12).fill(false);
    pos.forEach((p, k) => { ep[p] = 8 + k; isSlice[p] = true; });
    let u = 0;
    for (let i = 0; i < 12; i++) if (!isSlice[i]) ep[i] = u++;
    for (let m = 0; m < 18; m++) {
      const a = MEP[m];
      let idx = 0, k = 0;
      for (let i = 0; i < 12; i++) if (ep[a[i]] >= 8) { k++; idx += C[i][k]; }
      sliceMove[s * 18 + m] = idx;
    }
  }
  for (let c = 0; c < CP_N; c++) {
    const cp = unperm(c, 8);
    for (let g = 0; g < 10; g++) {
      const a = MCP[G1[g]];
      const ncp = new Array(8);
      for (let i = 0; i < 8; i++) ncp[i] = cp[a[i]];
      cpMove[c * 10 + g] = cpIdxOf(ncp);
    }
  }
  for (let s = 0; s < SP_N; s++) {
    const p = unperm(s, 4);
    const ep = idEp.slice();
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + p[i];
    for (let g = 0; g < 10; g++) {
      const a = MEP[G1[g]];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[a[i]];
      spMove[s * 10 + g] = spIdxOf(nep);
    }
  }
  for (let e = 0; e < EP8_N; e++) {
    const p = unperm(e, 8);
    const ep = idEp.slice();
    for (let i = 0; i < 8; i++) ep[i] = p[i];
    for (let g = 0; g < 10; g++) {
      const a = MEP[G1[g]];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[a[i]];
      ep8Move[e * 10 + g] = ep8IdxOf(nep);
    }
  }
  void idCp; void z8; void z12;
}

// ---------- pruning tables (BFS from solved) ----------
// `root` is the solved state's index: 0, except for tables holding the slice
// coordinate, whose solved value is 494 (slice edges home in slots 8..11).
function bfs18(size, move, pack, root) {
  const depth = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  depth[root] = 0; q[0] = root;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++], d = depth[s] + 1;
    const parts = pack(s);
    for (let m = 0; m < 18; m++) {
      let ns = 0;
      for (let k = 0; k < parts.length; k++) ns = ns * parts[k][0] + move[k][parts[k][1] * 18 + m];
      if (depth[ns] === 255) { depth[ns] = d; q[tail++] = ns; }
    }
  }
  return depth;
}

let twistD, flipSliceD, twistSliceD, csD, e8D;
function buildPruningTables() {
  twistD = bfs18(TWIST_N, [twistMove], (s) => [[TWIST_N, s]], 0);
  flipSliceD = bfs18(FLIP_N * SLICE_N, [flipMove, sliceMove], (s) => [[FLIP_N, (s / SLICE_N) | 0], [SLICE_N, s % SLICE_N]], SLICE_N - 1);
  twistSliceD = bfs18(TWIST_N * SLICE_N, [twistMove, sliceMove], (s) => [[TWIST_N, (s / SLICE_N) | 0], [SLICE_N, s % SLICE_N]], SLICE_N - 1);
  // Phase 2 tables: 10 G1 moves.
  csD = new Uint8Array(CP_N * SP_N).fill(255);
  {
    const q = new Int32Array(CP_N * SP_N);
    csD[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++], d = csD[s] + 1;
      const cp = (s / SP_N) | 0, sp = s % SP_N;
      const cb = cp * 10, sb = sp * 10;
      for (let g = 0; g < 10; g++) {
        const ns = cpMove[cb + g] * SP_N + spMove[sb + g];
        if (csD[ns] === 255) { csD[ns] = d; q[tail++] = ns; }
      }
    }
  }
  e8D = new Uint8Array(EP8_N).fill(255);
  {
    const q = new Int32Array(EP8_N);
    e8D[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++], d = e8D[s] + 1;
      const sb = s * 10;
      for (let g = 0; g < 10; g++) {
        const ns = ep8Move[sb + g];
        if (e8D[ns] === 255) { e8D[ns] = d; q[tail++] = ns; }
      }
    }
  }
}

// ---------- search ----------
const p1h = (tw, fl, sl) => {
  const a = twistD[tw], b = flipSliceD[fl * SLICE_N + sl], c = twistSliceD[tw * SLICE_N + sl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
};
const p2h = (cp, sp, ep8) => {
  const a = csD[cp * SP_N + sp], b = e8D[ep8];
  return a > b ? a : b;
};

let nodes = 0, nodeCap = NODE_CAP, p1Limit = 0, p2Limit = 0, p2DepthLimit = 0, aborted = false;
let collected = [], collectCap = STATES_CAP, collectSeen = null;
let startCube = null;

function collectState(seq) {
  let cp = startCube.cp, co = startCube.co, ep = startCube.ep, eo = startCube.eo;
  for (const m of seq) [cp, co, ep, eo] = applyMove(cp, co, ep, eo, m);
  const c = cpIdxOf(cp), s = spIdxOf(ep), e = ep8IdxOf(ep);
  const key = (c * SP_N + s) * EP8_N + e;
  if (collectSeen.has(key)) return;
  collectSeen.add(key);
  collected.push({ seq: seq.slice(), cp: c, sp: s, ep8: e, h2: p2h(c, s, e) });
}

// IDA* phase 1: reach G1. Same-face moves are skipped; opposite-face moves
// are kept in one canonical order (U before D, R before L, F before B) since
// opposite faces commute, so no reachable state is lost.
function p1dfs(tw, fl, sl, depth, prevFace, seq) {
  nodes++;
  if (nodes > nodeCap || nodes > p1Limit) { aborted = true; return; }
  const h = p1h(tw, fl, sl);
  if (h > depth) return;
  if (depth === 0) {
    if (h === 0 && collected.length < collectCap) collectState(seq);
    return;
  }
  const twB = tw * 18, flB = fl * 18, slB = sl * 18;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace === 3 && f === 0) continue;
    if (prevFace === 4 && f === 1) continue;
    if (prevFace === 5 && f === 2) continue;
    seq.push(m);
    p1dfs(twistMove[twB + m], flipMove[flB + m], sliceMove[slB + m], depth - 1, f, seq);
    seq.pop();
    if (aborted || collected.length >= collectCap) return;
  }
}

function p2dfs(cp, sp, ep8, depth, prevFace, seq) {
  nodes++;
  if (nodes > nodeCap || nodes > p2Limit) { aborted = true; return false; }
  const h = p2h(cp, sp, ep8);
  if (h > depth) return false;
  if (depth === 0) return h === 0;
  const cpB = cp * 10, spB = sp * 10, epB = ep8 * 10;
  for (let g = 0; g < 10; g++) {
    const m = G1[g], f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace === 3 && f === 0) continue;
    if (prevFace === 4 && f === 1) continue;
    if (prevFace === 5 && f === 2) continue;
    seq.push(m);
    if (p2dfs(cpMove[cpB + g], spMove[spB + g], ep8Move[epB + g], depth - 1, f, seq)) return true;
    seq.pop();
    if (aborted) return false;
  }
  return false;
}

function solvePhase2(cand, p2max) {
  const seq = [];
  for (let d = cand.h2; d <= p2max; d++) {
    p2Limit = nodes + P2_NODES;
    aborted = false;
    if (p2dfs(cand.cp, cand.sp, cand.ep8, d, -1, seq)) return seq.slice();
    if (nodes >= nodeCap || nodes >= p2DepthLimit || aborted) return null;
  }
  return null;
}

function solveCube(facelets) {
  startCube = fromFacelets(facelets);
  const tw0 = twistOf(startCube.co), fl0 = flipOf(startCube.eo), sl0 = sliceOf(startCube.ep);
  nodes = 0;
  nodeCap = NODE_CAP;
  let best = Infinity, bestSeq = null;
  const h0 = p1h(tw0, fl0, sl0);
  for (let d = h0; d <= P1_MAX; d++) {
    if (nodes >= nodeCap) break;
    if (best <= PAR_MIN) break;
    if (best <= d) break;
    collected = [];
    collectSeen = new Set();
    aborted = false;
    p1Limit = nodes + P1_DEPTH_CAP;
    p1dfs(tw0, fl0, sl0, d, -1, []);
    if (collected.length === 0) continue;
    collected.sort((a, b) => a.h2 - b.h2);
    const cands = collected.slice(0, CAND_CAP);
    p2DepthLimit = nodes + P2_DEPTH_CAP;
    let tries = 0;
    for (const cand of cands) {
      if (tries >= TRIES || nodes >= nodeCap || nodes >= p2DepthLimit || best <= PAR_MIN) break;
      const p2max = Math.min(P2_MAX, best === Infinity ? P2_MAX : best - d - 1);
      if (p2max < cand.h2) continue;
      tries++;
      const s2 = solvePhase2(cand, p2max);
      if (s2) {
        const total = d + s2.length;
        if (total < best) { best = total; bestSeq = cand.seq.concat(s2); }
      }
    }
  }
  return bestSeq;
}

// ---------- driver ----------
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

buildMoveTables();
buildPruningTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const seq = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), seq ? seq.map(moveName).join(' ') + '\n' : '\n');
}
