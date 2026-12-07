// Rubik's Cube solver for make.fun's rubiks-cube-solver-01.
// Herbert Kociemba's two-phase algorithm, implemented from scratch in this
// session: cubie model, Kociemba coordinates, pruning tables built at startup
// by breadth-first search, and a node-budgeted IDA* that keeps searching for
// shorter solutions instead of stopping at the first one.
//
// The program reads the 10 instances of a set from MAKEFUN_INPUT_DIR (each
// <id>/cube.txt holds a 54-letter Kociemba facelet string) and writes one
// <id>/solution.txt per instance to MAKEFUN_OUTPUT_DIR: a move string in the
// half-turn metric (U, U2, U' each count one move), moves separated by spaces.
//
// Deterministic: every budget is counted in search nodes, never wall time,
// and every shuffle comes from a seeded PRNG, so two runs write the same
// bytes. No network, no files outside the input and output directories.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move is face*3 + power:
// power 0 a clockwise quarter turn, 1 a half turn, 2 a counter-clockwise
// quarter turn, as seen looking at the face.
const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six face turns as cubie permutations and orientation deltas. For a
// move M applied to a cube C, the corner now at position i is the one that
// was at M.cp[i], with orientation (C.co[M.cp[i]] + M.co[i]) mod 3; same
// shape for the edges, mod 2. These are the cube's geometry: a U turn cycles
// the four U corners and U edges, an R turn twists the corners it moves, an
// F turn flips the edges it moves, and so on.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two cubie transforms: apply a, then b.
function compose(a: { cp: number[]; co: number[]; ep: number[]; eo: number[] },
  b: { cp: number[]; co: number[]; ep: number[]; eo: number[] }) {
  const cp = new Array<number>(8); const co = new Array<number>(8);
  const ep = new Array<number>(12); const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves as cubie transforms: face f, power p applies BASIC[f] p+1 times.
const MOVE = (() => {
  const out = [];
  for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) {
    let t = BASIC[f];
    for (let k = 0; k < p; k++) t = compose(t, BASIC[f]);
    out.push(t);
  }
  return out;
})();

// A cube in cubie form.
interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function solvedCube(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function applyMove(c: Cubie, m: number): Cubie {
  const t = MOVE[m];
  const cp = new Array<number>(8); const co = new Array<number>(8);
  const ep = new Array<number>(12); const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[t.cp[i]]; co[i] = (c.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[t.ep[i]]; eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// Facelet positions of each cubie's stickers, Kociemba's net: faces in the
// order U R F D L B, nine facelets each, row by row as seen from outside.
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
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

// The cube a 54-letter facelet string names, or null when it names none.
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ coordinates
// Kociemba's coordinates. Each is a function of the cubie state alone, and a
// move's effect on it depends only on its own value, so each has a move
// table built by applying the move to a representative cube.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = (() => {
  const t: number[][] = [];
  for (let n = 0; n <= 12; n++) {
    t.push([]);
    for (let k = 0; k <= 4; k++) {
      if (k < 0 || k > n) t[n][k] = 0;
      else if (k === 0 || k === n) t[n][k] = 1;
      else t[n][k] = t[n - 1][k - 1] + t[n - 1][k];
    }
  }
  return t;
})();

// Corner orientation: base-3 number of co[0..6]; co[7] follows from the sum.
function twistOf(co: number[]): number {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function setTwist(co: number[], v: number): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
// Edge orientation: base-2 number of eo[0..10]; eo[11] follows from parity.
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function setFlip(eo: number[], v: number): void {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v & 1; s += eo[i]; v >>= 1; }
  eo[11] = s % 2;
}
// UD-slice edges: the four edges FR FL BL BR (values 8..11) among the twelve
// slots, ranked colexicographically and inverted so the solved cube, whose
// slice edges sit in the middle-slice slots 8..11, is 0: positions p0<p1<p2<p3
// give 494 - (C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4)), a bijection onto 0..494.
function sliceOf(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return 494 - (CNK[p[0]][1] + CNK[p[1]][2] + CNK[p[2]][3] + CNK[p[3]][4]);
}
function setSlice(ep: number[], v: number): void {
  const pos: number[] = [];
  v = 494 - v;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= v) p++;
    pos[k - 1] = p;
    v -= CNK[p][k];
  }
  let s = 0; let u = 0;
  for (let i = 0; i < 12; i++) {
    if (s < 4 && pos[s] === i) { ep[i] = 8 + s; s++; }
    else { ep[i] = u; u++; }
  }
}
// Corner permutation: Lehmer code of cp.
function permIndex(p: number[]): number {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function setPerm(p: number[], idx: number): void {
  const n = p.length;
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx %= f;
    p[i] = avail.splice(k, 1)[0];
  }
}
// Corner permutation coordinate (0..40319) and UD-edge permutation (0..40319):
// the relative order of the eight UD edges (values 0..7) as they appear in
// the twelve slots, as a Lehmer code.
function cornerPermOf(cp: number[]): number { return permIndex(cp); }
function edgePermOf(ep: number[]): number {
  const sub: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) sub.push(ep[i]);
  return permIndex(sub);
}
// Slice-edge permutation (0..23): the order of the four slice edges
// (values 8..11) as they appear in the slots, as a Lehmer code of 0..3.
function slicePermOf(ep: number[]): number {
  const sub: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) sub.push(ep[i] - 8);
  return permIndex(sub);
}

// ------------------------------------------------------------------ move tables
// Each table maps (coordinate, move) to the coordinate after the move, built
// by applying the move to a representative cube: the coordinate's value is
// set, everything else is solved, the move is applied, the coordinate is
// read back. Representative cubes are built fresh per entry so no table
// depends on another coordinate's convention.
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const cornerMove = new Uint16Array(40320 * 18);
  const edgeMove = new Uint16Array(40320 * 18);
  const slicePermMove = new Uint16Array(24 * 18);
  for (let v = 0; v < 2187; v++) {
    const c = solvedCube(); setTwist(c.co, v);
    for (let m = 0; m < 18; m++) twistMove[v * 18 + m] = twistOf(applyMove(c, m).co);
  }
  for (let v = 0; v < 2048; v++) {
    const c = solvedCube(); setFlip(c.eo, v);
    for (let m = 0; m < 18; m++) flipMove[v * 18 + m] = flipOf(applyMove(c, m).eo);
  }
  for (let v = 0; v < 495; v++) {
    const c = solvedCube(); setSlice(c.ep, v);
    for (let m = 0; m < 18; m++) sliceMove[v * 18 + m] = sliceOf(applyMove(c, m).ep);
  }
  for (let v = 0; v < 40320; v++) {
    const c = solvedCube(); setPerm(c.cp, v);
    for (let m = 0; m < 18; m++) cornerMove[v * 18 + m] = cornerPermOf(applyMove(c, m).cp);
  }
  for (let v = 0; v < 40320; v++) {
    const c = solvedCube();
    const sub: number[] = []; // UD edges in the first eight slots, slice edges after
    const tmp = new Array<number>(8); setPerm(tmp, v);
    for (let i = 0; i < 8; i++) c.ep[i] = tmp[i];
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + i;
    for (let m = 0; m < 18; m++) edgeMove[v * 18 + m] = edgePermOf(applyMove(c, m).ep);
    void sub;
  }
  for (let v = 0; v < 24; v++) {
    const c = solvedCube();
    const tmp = new Array<number>(4); setPerm(tmp, v);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + tmp[i];
    for (let m = 0; m < 18; m++) slicePermMove[v * 18 + m] = slicePermOf(applyMove(c, m).ep);
  }
  return { twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove };
}

// ------------------------------------------------------------------ pruning tables
// Breadth-first distances over a pair of coordinates. Phase 1: (slice, twist)
// and (slice, flip), all 18 moves. Phase 2: (corner permutation, slice
// permutation) and (UD-edge permutation, slice permutation), the ten moves of
// the subgroup G1 only (quarter turns of U and D, half turns of R, L, F, B).
// A table entry is the exact distance from solved within its pair, so each
// is an admissible heuristic for the full cube.
function bfsPair(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array,
  moves: number[]): Int8Array {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0; let tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0; const b = cur % sizeB;
    const d = dist[cur];
    for (const m of moves) {
      const na = moveA[a * 18 + m]; const nb = moveB[b * 18 + m];
      const nxt = na * sizeB + nb;
      if (dist[nxt] < 0) { dist[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return dist;
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

function buildPruningTables(t: ReturnType<typeof buildMoveTables>) {
  const sliceTwist = bfsPair(495, 2187, t.sliceMove, t.twistMove, ALL_MOVES);
  const sliceFlip = bfsPair(495, 2048, t.sliceMove, t.flipMove, ALL_MOVES);
  const cornerSlice = bfsPair(40320, 24, t.cornerMove, t.slicePermMove, G1_MOVES);
  const edgeSlice = bfsPair(40320, 24, t.edgeMove, t.slicePermMove, G1_MOVES);
  return { sliceTwist, sliceFlip, cornerSlice, edgeSlice };
}

// ------------------------------------------------------------------ search
// Node budgets, never the clock: the same input must always produce the same
// output, so every limit below is counted in search nodes.
const NODES_PER_CUBE = 40000000;
const P2_BUDGET = 100000;
const MAX_ATTEMPTS = 60;
const COLLECT_PER_DEPTH = 60;
const MAX_PHASE1_DEPTH = 14;
const MAX_PHASE2_DEPTH = 18;

const OPP = [3, 4, 5, 0, 1, 2];

interface Tables { twistMove: Uint16Array; flipMove: Uint16Array; sliceMove: Uint16Array;
  cornerMove: Uint16Array; edgeMove: Uint16Array; slicePermMove: Uint16Array; }
interface Pruning { sliceTwist: Int8Array; sliceFlip: Int8Array; cornerSlice: Int8Array; edgeSlice: Int8Array; }
interface State { tw: number; fl: number; sl: number; cp: number; ep: number; sp: number; }

function coordsOf(c: Cubie): State {
  return { tw: twistOf(c.co), fl: flipOf(c.eo), sl: sliceOf(c.ep),
    cp: cornerPermOf(c.cp), ep: edgePermOf(c.ep), sp: slicePermOf(c.ep) };
}

// Deterministic PRNG (mulberry32) and a small string hash for seeding it.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

interface Ctx {
  t: Tables; prun: Pruning; nodes: number; budget: number;
  order: number[]; collect: number;
  // Per-leaf phase-2 node cap: a phase-2 search that spends more than this
  // on one phase-1 leaf is abandoned, so the budget goes to sampling more
  // leaves instead of proving a bad leaf is bad.
  p2Nodes: number; p2Budget: number; p2Aborted: boolean;
}

// Phase 1: collect up to ctx.collect solutions of length exactly `depth`
// that reach G1 (twist 0, flip 0, slice 0), in the order of ctx.order.
// Only the phase-1 coordinates (twist, flip, slice) are tracked here: the
// phase-2 coordinates are not functions of themselves alone outside G1, so
// they are recomputed from the cube at the leaf instead.
function dfs1(ctx: Ctx, tw: number, fl: number, sl: number,
  depth: number, lastFace: number, path: number[], out: number[][]): void {
  if (out.length >= ctx.collect || ctx.nodes >= ctx.budget) return;
  ctx.nodes++;
  const t = ctx.t; const prun = ctx.prun;
  const h = Math.max(prun.sliceTwist[sl * 2187 + tw], prun.sliceFlip[sl * 2048 + fl]);
  if (h > depth) return;
  if (depth === 0) {
    if (h === 0) out.push(path.slice());
    return;
  }
  for (const m of ctx.order) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
    path.push(m);
    dfs1(ctx, t.twistMove[tw * 18 + m], t.flipMove[fl * 18 + m], t.sliceMove[sl * 18 + m],
      depth - 1, face, path, out);
    path.pop();
    if (out.length >= ctx.collect || ctx.nodes >= ctx.budget) return;
  }
}

// Phase 2: true when a solution of length at most `depth` exists within G1,
// leaving the moves in path. Called with increasing depths, the first success
// is the optimal phase-2 length for the state.
function dfs2(ctx: Ctx, cp: number, ep: number, sp: number,
  depth: number, lastFace: number, path: number[]): boolean {
  if (ctx.nodes >= ctx.budget) return false;
  ctx.nodes++;
  ctx.p2Nodes++;
  if (ctx.p2Nodes > ctx.p2Budget) { ctx.p2Aborted = true; return false; }
  const t = ctx.t; const prun = ctx.prun;
  const h = Math.max(prun.cornerSlice[cp * 24 + sp], prun.edgeSlice[ep * 24 + sp]);
  if (h > depth) return false;
  if (h === 0) return true;
  if (depth === 0) return false;
  for (const m of G1_MOVES) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
    path.push(m);
    if (dfs2(ctx, t.cornerMove[cp * 18 + m], t.edgeMove[ep * 18 + m],
      t.slicePermMove[sp * 18 + m], depth - 1, face, path)) return true;
    path.pop();
    if (ctx.nodes >= ctx.budget) return false;
  }
  return false;
}

// Solve one cube: two-phase search over several shuffled move orders and
// phase-1 depths, keeping the shortest complete solution. Stops early once
// a solution of 14 moves or fewer is found: par is L-2 with L in 16..18,
// so par is at least 14 and 14 moves always scores the full 1,000 points.
function solveCube(cube: Cubie, facelets: string, t: Tables, prun: Pruning): number[] {
  const start = coordsOf(cube);
  const ctx: Ctx = { t, prun, nodes: 0, budget: NODES_PER_CUBE, order: ALL_MOVES.slice(), collect: COLLECT_PER_DEPTH, p2Nodes: 0, p2Budget: P2_BUDGET, p2Aborted: false };
  const h1 = Math.max(prun.sliceTwist[start.sl * 2187 + start.tw], prun.sliceFlip[start.sl * 2048 + start.fl]);
  let best: number[] | null = null;
  let bestLen = Infinity;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // A fresh move order per attempt, seeded by the cube: different orders
    // find different first phase-1 solutions, hence different totals.
    const rng = mulberry32(hashString(facelets) ^ (attempt * 2654435761));
    const order = ALL_MOVES.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    }
    ctx.order = order;
    for (let d1 = h1; d1 <= MAX_PHASE1_DEPTH && d1 < bestLen; d1++) {
      if (ctx.nodes >= ctx.budget) break;
      const sols: number[][] = [];
      dfs1(ctx, start.tw, start.fl, start.sl, d1, -1, [], sols);
      for (const moves1 of sols) {
        // The cube after phase 1, recomputed exactly: its phase-2
        // coordinates are read off here, not tracked through phase 1.
        let end = cube;
        for (const m of moves1) end = applyMove(end, m);
        const e = coordsOf(end);
        const h2 = Math.max(prun.cornerSlice[e.cp * 24 + e.sp], prun.edgeSlice[e.ep * 24 + e.sp]);
        let p2: number[] | null = null;
        for (let d2 = h2; d2 <= MAX_PHASE2_DEPTH && d2 < bestLen - d1; d2++) {
          if (ctx.nodes >= ctx.budget) break;
          ctx.p2Nodes = 0; ctx.p2Aborted = false;
          const path: number[] = [];
          if (dfs2(ctx, e.cp, e.ep, e.sp, d2, -1, path)) { p2 = path; break; }
          if (ctx.p2Aborted) break;
        }
        if (p2 !== null) {
          const total = d1 + p2.length;
          if (total < bestLen) {
            bestLen = total;
            best = [...moves1, ...p2];
            if (bestLen <= 14) return best;
          }
        }
        if (ctx.nodes >= ctx.budget) break;
      }
      if (ctx.nodes >= ctx.budget) break;
    }
    if (ctx.nodes >= ctx.budget) break;
  }
  return best ?? [];
}

// ------------------------------------------------------------------ main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const tables = buildMoveTables();
const pruning = buildPruningTables(tables);
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  mkdirSync(join(O, id), { recursive: true });
  // An unreadable cube still gets a (valueless but valid) empty answer.
  const moves = cube === null ? [] : solveCube(cube, facelets, tables, pruning);
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
