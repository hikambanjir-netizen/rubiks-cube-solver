// rubiks-cube-solver-01: a Kociemba two-phase solver, written from scratch.
// One program answers a set of 10 scrambled cubes in a single run:
//   node /bot/main.ts            (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories, as the kit's starter does.
// No network, no clock, no randomness: the search is bounded by node counts, so two runs
// write the same bytes. Pure Node built-ins only.
//
// Method: cubie-level cube (corner/edge permutation + orientation). Phase 1 drives the
// cube into the subgroup G1 (all corners and edges oriented, UD-slice edges in their
// slice) with an IDA* search over 18 moves, pruned by (slice,twist) and (slice,flip)
// tables. Phase 2 solves inside G1 with the 10 quarter/half turns of U, D and the
// half turns of R, L, F, B, pruned by (corner-perm, slice-perm) and (edge-perm,
// slice-perm) tables. All move and pruning tables are generated at startup from the
// move definitions; nothing is read from disk but the inputs.

// ---------------------------------------------------------------------------
// Cube model. Corner slots URF UFL ULB UBR DFR DLF DBL DRB (0..7); edge slots
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move cube is {cp, co, ep, eo}:
// applying it to a state S gives cp'[to] = S.cp[m.cp[to]],
// co'[to] = (S.co[m.cp[to]] + m.co[to]) mod 3 (edges mod 2 likewise).
// The six face turns below are the competition's own move definitions
// (generator/subject/cube.mjs in the kit): U R F D L B, clockwise as seen
// looking at the face.
// ---------------------------------------------------------------------------

type MoveCube = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const BASIC: MoveCube[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// Compose move cubes: apply A, then B.
function composeMove(a: MoveCube, b: MoveCube): MoveCube {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES: MoveCube[] = [];
for (let f = 0; f < 6; f++) {
  let acc = BASIC[f];
  MOVES.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVES.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVES.push(acc);
}
// G1 moves (phase 2): U U2 U' D D2 D' R2 L2 F2 B2, as 18-move indices.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Cubie state and facelet parsing (Kociemba's 54-letter order U R F D L B).
// ---------------------------------------------------------------------------

type CubeState = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedState(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneState(s: CubeState): CubeState {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

// Apply move-cube m to state s in place.
function applyMove(s: CubeState, m: MoveCube): void {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = s.cp[m.cp[to]];
    co[to] = (s.co[m.cp[to]] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = s.ep[m.ep[to]];
    eo[to] = (s.eo[m.ep[to]] + m.eo[to]) % 2;
  }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
}

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form; null when it names no cube.
function fromFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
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

// The facelet string of a cubie state (the inverse of fromFacelets).
function toFacelets(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
    }
  }
  return out.join('');
}

function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations. A facelet's 3D position follows the net in the header:
// x right, y up, z out (toward F). Rotating the cube changes which axis is
// U/D, so the two-phase search sees a different G1 subgroup and can find a
// shorter solution; a solution found on a rotated cube maps back move by move
// (a turn of face f in the rotated frame is a turn of the face the rotation
// sent to f, same power) and is verified on the original cube before use.
// ---------------------------------------------------------------------------

const FACE_NORMAL = [
  [0, 1, 0], // U
  [1, 0, 0], // R
  [0, 0, 1], // F
  [0, -1, 0], // D
  [-1, 0, 0], // L
  [0, 0, -1], // B
];

function faceletCoords(face: number, r: number, c: number): [number, number, number] {
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U
    case 1: return [1, 1 - r, 1 - c]; // R
    case 2: return [c - 1, 1 - r, 1]; // F
    case 3: return [c - 1, -1, 1 - r]; // D
    case 4: return [-1, 1 - r, c - 1]; // L
    default: return [1 - c, 1 - r, -1]; // B
  }
}

function faceletRC(face: number, x: number, y: number, z: number): [number, number] {
  switch (face) {
    case 0: return [z + 1, x + 1]; // U
    case 1: return [1 - y, 1 - z]; // R
    case 2: return [1 - y, x + 1]; // F
    case 3: return [1 - z, x + 1]; // D
    case 4: return [1 - y, z + 1]; // L
    default: return [1 - y, 1 - x]; // B
  }
}

function normalToFace(nx: number, ny: number, nz: number): number {
  for (let f = 0; f < 6; f++) {
    const n = FACE_NORMAL[f];
    if (n[0] === nx && n[1] === ny && n[2] === nz) return f;
  }
  return -1;
}

type Rotation = {
  map: (x: number, y: number, z: number) => [number, number, number];
  invMap: (x: number, y: number, z: number) => [number, number, number];
};

// Identity (U stays U), F becomes U, R becomes U.
const ROTATIONS: Rotation[] = [
  {
    map: (x, y, z) => [x, y, z],
    invMap: (x, y, z) => [x, y, z],
  },
  {
    map: (x, y, z) => [x, z, -y],
    invMap: (x, y, z) => [x, -z, y],
  },
  {
    map: (x, y, z) => [-y, x, z],
    invMap: (x, y, z) => [y, -x, z],
  },
];

// The face map of a rotation: old face -> new face (where the old face's
// facelets end up). Renaming the letters of a geometrically rotated facelet
// string by this map re-expresses the cube in the rotated labelling, with
// centres matching their faces again, so fromFacelets accepts it.
function faceMapOf(rot: Rotation): number[] {
  const m: number[] = [];
  for (let f = 0; f < 6; f++) {
    const n = FACE_NORMAL[f];
    const [mx, my, mz] = rot.map(n[0], n[1], n[2]);
    m.push(normalToFace(mx, my, mz));
  }
  return m;
}

function relabelFacelets(s: string, rename: number[]): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[rename[FACES.indexOf(s[i])]];
  return out.join('');
}

function rotateFacelets(s: string, rot: Rotation): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    const r = ((i % 9) / 3) | 0;
    const c = i % 3;
    const [x, y, z] = faceletCoords(face, r, c);
    const [nx, ny, nz] = rot.map(x, y, z);
    const n = FACE_NORMAL[face];
    const [mx, my, mz] = rot.map(n[0], n[1], n[2]);
    const nf = normalToFace(mx, my, mz);
    const [nr, nc] = faceletRC(nf, nx, ny, nz);
    out[nf * 9 + nr * 3 + nc] = s[i];
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates. Twist 0..2186 (corner orientation, base 3 over 7 corners),
// flip 0..2047 (edge orientation, base 2 over 11 edges), slice 0..494
// (combination index of the 4 UD-slice edge slots, colex order; solved = 494),
// corner permutation 0..40319 and UD-edge permutation 0..40319 (factorial
// number system), slice permutation 0..23 (the 4 slice edges over their slots).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

function getTwist(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function setTwist(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}
function getFlip(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function setFlip(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
}
function getSlice(ep: number[]): number {
  let s = 0;
  let k = 1;
  for (let j = 0; j < 12; j++) {
    if (ep[j] >= 8) {
      s += CNK[j][k];
      k++;
    }
  }
  return s;
}
function setSlice(s: number, ep: number[]): void {
  // Colex decode: pick the 4 slots, largest first.
  const slots: number[] = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let j = k - 1;
    while (j + 1 <= 11 && CNK[j + 1][k] <= rem) j++;
    slots.push(j);
    rem -= CNK[j][k];
  }
  slots.sort((a, b) => a - b);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0;
  let ri = 0;
  for (let j = 0; j < 12; j++) {
    if (si < 4 && slots[si] === j) {
      ep[j] = 8 + si;
      si++;
    } else {
      ep[j] = rest[ri++];
    }
  }
}
function getPerm(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let cnt = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) cnt++;
    idx += cnt * FACT[p.length - 1 - i];
  }
  return idx;
}
function setPerm(idx: number, p: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < p.length; i++) avail.push(i);
  for (let i = 0; i < p.length; i++) {
    const f = FACT[p.length - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
}
function getCP(cp: number[]): number {
  return getPerm(cp);
}
function setCP(idx: number, cp: number[]): void {
  setPerm(idx, cp);
}
// UD-edge permutation: the 8 non-slice edges over slots 0..7.
function getEP8(ep: number[]): number {
  const p = new Array<number>(8);
  for (let i = 0; i < 8; i++) p[i] = ep[i];
  return getPerm(p);
}
function setEP8(idx: number, ep: number[]): void {
  const p = new Array<number>(8);
  setPerm(idx, p);
  for (let i = 0; i < 8; i++) ep[i] = p[i];
  for (let i = 8; i < 12; i++) ep[i] = i;
}
// Slice permutation: the 4 slice edges over slots 8..11, as 0..3.
function getSP(ep: number[]): number {
  const p = new Array<number>(4);
  for (let i = 0; i < 4; i++) p[i] = ep[8 + i] - 8;
  return getPerm(p);
}
function setSP(idx: number, ep: number[]): void {
  const p = new Array<number>(4);
  setPerm(idx, p);
  for (let i = 0; i < 4; i++) ep[8 + i] = p[i] + 8;
}

// ---------------------------------------------------------------------------
// Move tables, generated at startup by applying each move to a state carrying
// one coordinate and reading the coordinate back.
// ---------------------------------------------------------------------------

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const spMove = new Uint8Array(24 * 10);

  // Work directly on one coordinate array at a time: applying a move cube to
  // a coordinate needs only that coordinate's own permutation and twist.
  const co = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let t = 0; t < 2187; t++) {
    setTwist(t, co);
    for (let m = 0; m < 18; m++) {
      const mc = MOVES[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mc.cp[to]] + mc.co[to]) % 3;
      twistMove[t * 18 + m] = getTwist(nco);
    }
  }
  const eo = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let f = 0; f < 2048; f++) {
    setFlip(f, eo);
    for (let m = 0; m < 18; m++) {
      const mc = MOVES[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[mc.ep[to]] + mc.eo[to]) % 2;
      flipMove[f * 18 + m] = getFlip(neo);
    }
  }
  const ep = new Array<number>(12);
  const nep = new Array<number>(12);
  for (let sl = 0; sl < 495; sl++) {
    setSlice(sl, ep);
    for (let m = 0; m < 18; m++) {
      const mc = MOVES[m];
      for (let to = 0; to < 12; to++) nep[to] = ep[mc.ep[to]];
      sliceMove[sl * 18 + m] = getSlice(nep);
    }
  }
  const cp = new Array<number>(8);
  const ncp = new Array<number>(8);
  for (let c = 0; c < 40320; c++) {
    setCP(c, cp);
    for (let g = 0; g < 10; g++) {
      const mc = MOVES[G1_MOVES[g]];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mc.cp[to]];
      cpMove[c * 10 + g] = getCP(ncp);
    }
  }
  const ep8 = new Array<number>(12);
  const nep8 = new Array<number>(12);
  for (let e = 0; e < 40320; e++) {
    setEP8(e, ep8);
    for (let g = 0; g < 10; g++) {
      const mc = MOVES[G1_MOVES[g]];
      for (let to = 0; to < 12; to++) nep8[to] = ep8[mc.ep[to]];
      epMove[e * 10 + g] = getEP8(nep8);
    }
  }
  const spe = new Array<number>(12);
  const nspe = new Array<number>(12);
  for (let sp = 0; sp < 24; sp++) {
    for (let i = 0; i < 12; i++) spe[i] = i;
    setSP(sp, spe);
    for (let g = 0; g < 10; g++) {
      const mc = MOVES[G1_MOVES[g]];
      for (let to = 0; to < 12; to++) nspe[to] = spe[mc.ep[to]];
      spMove[sp * 10 + g] = getSP(nspe);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

// ---------------------------------------------------------------------------
// Pruning tables, generated at startup by breadth-first search from solved.
// sliceTwistPrun[slice * 2187 + twist] and sliceFlipPrun[slice * 2048 + flip]
// bound phase-1 depth; cpSlicePrun[cp * 24 + sp] and epSlicePrun[ep * 24 + sp]
// bound phase-2 depth. Unvisited stays 255; every entry is reached.
// ---------------------------------------------------------------------------

function buildPrune(
  size: number,
  start: number,
  expand: (idx: number, visit: (nidx: number) => void) => void,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx] + 1;
    expand(idx, (nidx) => {
      if (table[nidx] === 255) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    });
  }
  return table;
}

function buildPruningTables(mt: ReturnType<typeof buildMoveTables>) {
  const sliceTwistPrun = buildPrune(495 * 2187, 494 * 2187 + 0, (idx, visit) => {
    const sl = (idx / 2187) | 0;
    const tw = idx % 2187;
    for (let m = 0; m < 18; m++) {
      visit(mt.sliceMove[sl * 18 + m] * 2187 + mt.twistMove[tw * 18 + m]);
    }
  });
  const sliceFlipPrun = buildPrune(495 * 2048, 494 * 2048 + 0, (idx, visit) => {
    const sl = (idx / 2048) | 0;
    const fl = idx % 2048;
    for (let m = 0; m < 18; m++) {
      visit(mt.sliceMove[sl * 18 + m] * 2048 + mt.flipMove[fl * 18 + m]);
    }
  });
  const cpSlicePrun = buildPrune(40320 * 24, 0, (idx, visit) => {
    const cp = (idx / 24) | 0;
    const sp = idx % 24;
    for (let g = 0; g < 10; g++) {
      visit(mt.cpMove[cp * 10 + g] * 24 + mt.spMove[sp * 10 + g]);
    }
  });
  const epSlicePrun = buildPrune(40320 * 24, 0, (idx, visit) => {
    const ep = (idx / 24) | 0;
    const sp = idx % 24;
    for (let g = 0; g < 10; g++) {
      visit(mt.epMove[ep * 10 + g] * 24 + mt.spMove[sp * 10 + g]);
    }
  });
  return { sliceTwistPrun, sliceFlipPrun, cpSlicePrun, epSlicePrun };
}

// ---------------------------------------------------------------------------
// Search. Phase 1 is a depth-limited DFS over the 18 moves on (twist, flip,
// slice), pruned by the two phase-1 tables; it enumerates every phase-1
// solution of exactly the target depth, up to a cap. Phase 2 is an IDA*
// over the 10 G1 moves on (corner perm, UD-edge perm, slice perm), pruned by
// the two phase-2 tables. The outer loop raises the total length until a
// solution is found, so the first solution is the shortest the search reaches.
// Move order rules (safe for IDA* completeness): never two moves on the same
// face in a row, and opposite faces only in canonical order (U before D,
// R before L, F before B), since such pairs commute. All budgets are node
// counts, never the clock, so the run is deterministic.
// ---------------------------------------------------------------------------

type MoveTables = ReturnType<typeof buildMoveTables>;
type PruneTables = ReturnType<typeof buildPruningTables>;

class Solver {
  nodes = 0;
  nodeLimit = 0;
  aborted = false;
  totalNodes = 0;
  totalNodeCap = 800000000;
  p1Cap = 0;
  p1Solutions: number[][] = [];
  p2CallLimit = 30000;
  p2Budget = 0;
  p2Cutoff = false;
  statNodes1 = 0;
  statNodes2 = 0;
  statP1Found = 0;
  statP2Calls = 0;
  statP2Nodes = 0;

  mt: MoveTables;
  pt: PruneTables;

  constructor(mt: MoveTables, pt: PruneTables) {
    this.mt = mt;
    this.pt = pt;
  }

  private h1(twist: number, flip: number, slice: number): number {
    const a = this.pt.sliceTwistPrun[slice * 2187 + twist];
    const b = this.pt.sliceFlipPrun[slice * 2048 + flip];
    return a > b ? a : b;
  }

  private h2(cp: number, ep8: number, sp: number): number {
    const a = this.pt.cpSlicePrun[cp * 24 + sp];
    const b = this.pt.epSlicePrun[ep8 * 24 + sp];
    return a > b ? a : b;
  }

  private dfs1(
    twist: number,
    flip: number,
    slice: number,
    depth: number,
    lastFace: number,
    path: number[],
  ): void {
    if (this.aborted || this.p1Solutions.length >= this.p1Cap) return;
    if (++this.nodes > this.nodeLimit || ++this.totalNodes > this.totalNodeCap) {
      this.aborted = true;
      return;
    }
    this.statNodes1++;
    if (this.h1(twist, flip, slice) > depth) return;
    if (depth === 0) {
      if (twist === 0 && flip === 0 && slice === 494) {
        this.p1Solutions.push(path.slice());
        this.statP1Found++;
      }
      return;
    }
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && (face + 3) % 6 === lastFace && lastFace > face) continue;
      const nt = this.mt.twistMove[twist * 18 + m];
      const nf = this.mt.flipMove[flip * 18 + m];
      const ns = this.mt.sliceMove[slice * 18 + m];
      path.push(m);
      this.dfs1(nt, nf, ns, depth - 1, face, path);
      path.pop();
      if (this.aborted || this.p1Solutions.length >= this.p1Cap) return;
    }
  }

  private dfs2(
    cp: number,
    ep8: number,
    sp: number,
    depth: number,
    lastFace: number,
    path: number[],
  ): boolean {
    if (this.aborted) return false;
    if (++this.nodes > this.nodeLimit || ++this.totalNodes > this.totalNodeCap) {
      this.aborted = true;
      return false;
    }
    if (this.nodes > this.p2Budget) {
      this.p2Cutoff = true;
      return false;
    }
    this.statNodes2++;
    if (this.h2(cp, ep8, sp) > depth) return false;
    if (depth === 0) return cp === 0 && ep8 === 0 && sp === 0;
    for (let g = 0; g < 10; g++) {
      const m = G1_MOVES[g];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && (face + 3) % 6 === lastFace && lastFace > face) continue;
      const ncp = this.mt.cpMove[cp * 10 + g];
      const nep = this.mt.epMove[ep8 * 10 + g];
      const nsp = this.mt.spMove[sp * 10 + g];
      path.push(m);
      if (this.dfs2(ncp, nep, nsp, depth - 1, face, path)) return true;
      path.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  private solvePhase2(cp: number, ep8: number, sp: number, maxDepth: number): number[] | null {
    this.statP2Calls++;
    const before = this.nodes;
    this.p2Budget = this.nodes + this.p2CallLimit;
    this.p2Cutoff = false;
    const h = this.h2(cp, ep8, sp);
    for (let d = h; d <= maxDepth; d++) {
      const path: number[] = [];
      if (this.dfs2(cp, ep8, sp, d, -1, path)) {
        this.statP2Nodes += this.nodes - before;
        return path;
      }
      if (this.aborted || this.p2Cutoff) {
        this.statP2Nodes += this.nodes - before;
        return null;
      }
    }
    this.statP2Nodes += this.nodes - before;
    return null;
  }

  // Search for a solution of total length at most maxTotal. Phase-1 solutions
  // are enumerated once per depth and cached across total lengths (a depth's
  // solutions do not depend on the total), most promising first by phase-2
  // lower bound, so no work is repeated as the total rises.
  private search(state: CubeState, maxTotal: number): number[] | null {
    const twist0 = getTwist(state.co);
    const flip0 = getFlip(state.eo);
    const slice0 = getSlice(state.ep);
    const h1 = this.h1(twist0, flip0, slice0);
    const cache = new Map<
      number,
      { sol: number[]; cp: number; ep8: number; sp: number; h2: number }[]
    >();
    for (let total = h1; total <= maxTotal; total++) {
      for (let d1 = h1; d1 <= Math.min(12, total); d1++) {
        let list = cache.get(d1);
        if (!list) {
          this.p1Solutions = [];
          const path: number[] = [];
          this.dfs1(twist0, flip0, slice0, d1, -1, path);
          if (this.aborted) return null;
          list = this.p1Solutions.map((sol) => {
            const s2 = cloneState(state);
            for (const m of sol) applyMove(s2, MOVES[m]);
            const cp = getCP(s2.cp);
            const ep8 = getEP8(s2.ep);
            const sp = getSP(s2.ep);
            return { sol, cp, ep8, sp, h2: this.h2(cp, ep8, sp) };
          });
          list.sort((a, b) => a.h2 - b.h2);
          cache.set(d1, list);
        }
        const limit = total - d1;
        for (const item of list) {
          if (item.h2 > limit) break;
          const sol2 = this.solvePhase2(item.cp, item.ep8, item.sp, limit);
          if (sol2) return [...item.sol, ...sol2];
          if (this.aborted) return null;
        }
      }
    }
    return null;
  }

  // Solve one cube in one orientation. Attempts widen the total length and
  // the budgets; phase 1 reaches G1 within 12 moves and phase 2 within 18,
  // so 30 always suffices.
  solveOriented(state: CubeState): number[] | null {
    const attempts: [number, number, number, number][] = [
      [24, 5000, 200000000, 10000000],
      [26, 5000, 200000000, 10000000],
      [30, 5000, 200000000, 10000000],
    ];
    for (const [maxTotal, cap, nodeLimit, p2CallLimit] of attempts) {
      this.nodes = 0;
      this.nodeLimit = nodeLimit;
      this.aborted = false;
      this.p1Cap = cap;
      this.p2CallLimit = p2CallLimit;
      const sol = this.search(state, maxTotal);
      if (sol) return sol;
      if (!this.aborted) return null;
    }
    return null;
  }

  // Solve one cube, trying each axis as U/D and keeping the shortest solution
  // that verifies on the original cube. A rotation that maps wrong (a bug in
  // the geometry) can only lose that orientation: its mapped-back solution
  // fails the check and is skipped, never shipped.
  solveCube(state: CubeState): number[] | null {
    const facelets = toFacelets(state);
    let best: number[] | null = null;
    for (let ri = 0; ri < ROTATIONS.length; ri++) {
      const rot = ROTATIONS[ri];
      const rstate =
        ri === 0
          ? state
          : fromFacelets(relabelFacelets(rotateFacelets(facelets, rot), faceMapOf(rot)));
      if (!rstate) continue;
      const sol = this.solveOriented(rstate);
      if (!sol) continue;
      let mapped: number[];
      if (ri === 0) {
        mapped = sol;
      } else {
        mapped = sol.map((m) => {
          const face = (m / 3) | 0;
          const pow = m % 3;
          const n = FACE_NORMAL[face];
          const [ox, oy, oz] = rot.invMap(n[0], n[1], n[2]);
          return normalToFace(ox, oy, oz) * 3 + pow;
        });
      }
      const check = cloneState(state);
      for (const m of mapped) applyMove(check, MOVES[m]);
      if (!isSolved(check)) continue;
      if (!best || mapped.length < best.length) best = mapped;
      if (this.totalNodes > this.totalNodeCap) break;
    }
    return best;
  }
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function main(): void {
  const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const moveTables = buildMoveTables();
  const pruneTables = buildPruningTables(moveTables);
  const solver = new Solver(moveTables, pruneTables);

  for (const id of readdirSync(INPUT_DIR).sort()) {
    let moves: number[] = [];
    try {
      const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
      const state = fromFacelets(text);
      if (state) {
        const sol = solver.solveCube(state);
        if (sol) moves = sol;
      }
    } catch {
      moves = [];
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

// Run only when executed directly (node /bot/main.ts), not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { Solver, buildMoveTables, buildPruningTables, fromFacelets, toFacelets, rotateFacelets, relabelFacelets, faceMapOf, ROTATIONS, getTwist, getFlip, getSlice, getCP, getEP8, getSP, MOVE_NAMES, MOVES, applyMove, cloneState, isSolved };
