// Lumopolis: cap repair for a grouped map (GROUPCAP-3). A pure, deterministic port of the research solver ls11b
// (generic mode): buildings over the size cap shed atoms (indivisible file groups) to neighbouring buildings of the same
// distance, without burying a protected family's lead (rule R) and without splitting a building into new pieces.
//
// The objective is lexicographic: over-cap buildings, failing anchors, total rule-R shortfall, files moved, atoms moved
// (then a rank, for a total order). A distance class whose non-fixed buildings hold more files than the cap allows them
// all is guarded (GROUPCAP-4, G2): there a building that starts over the cap has no limit and every other building's limit
// is the cap, so over-cap leaves that class's key and the repair never makes a new over-cap building. Per cluster of
// nearby seed buildings the solve runs:
//   1. greedy: a cap-feasible incumbent, one atom at a time;
//   2. descent: single then pair moves while the key drops;
//   3. kicks: seeded random perturbations, each followed by a descent, kept only when better;
//   4. exact search at width 1, then width 2 (W1/W2), with the escape rule (ESC);
//   5. soft phase when width 2 cannot meet rule R: (a) fewest failing anchors, (b) least shortfall, (c) the tie probe;
//   6. ejection chain when the exact search ran out of budget and the incumbent still fails.
// Every count is a step count, never a clock, so a result depends only on the input and the options. The whole solve is a
// generator that yields every `slice` steps, so a host can spread it over many turns; yielding never changes the result.

/** One move: an atom and the building (root id) it ends in. */
export type CapMove = [atom: number, root: number]
type Move = CapMove
export type Key5 = [number, number, number, number, number]
type Key6 = [number, number, number, number, number, number]
type Gen<T> = Generator<void, T, unknown>

/** One captured map (the shape group.ts builds). The solve never writes to it. */
export interface CapInput {
  /** Per atom: never moves; a building holding one is fixed. */
  fixed: boolean[]
  /** Per file: family id (rule R compares families). */
  kin: number[]
  /** Per atom: distance class; atoms only move between buildings of their own distance. */
  dist: number[]
  /** Per atom: index (into files) of its smallest file, which names it. */
  bMin: number[]
  /** Per atom: [neighbour atom, link weight] pairs. */
  adj: [number, number][][]
  /** Per file: owning atom, or -1. */
  owner: number[]
  /** Per atom: building (root id). */
  root: number[]
  /** File paths. */
  files: string[]
}

export interface CapOptions {
  /** Whole-solve step limit (search nodes and kick evaluations); past it every search stops. */
  total?: number
  /** Step budget of each ejection-chain sub-search. */
  chainBudget?: number
  /** Iterated-descent kicks per cluster. */
  kicks?: number
  /** Step budget of each cluster's exact search. */
  budget?: number
  /** Building size cap, in files. */
  cap?: number
  /** Least lead-family size for an atom to be protected (default ceil(files / 180)). */
  rmin?: number
  /** Least lead-family share for an atom to be protected, as [numerator, denominator] (default 3/4). */
  rfrac?: readonly [number, number]
  /**
   * Rule switches, both on by default. The product never turns them off: they exist so a test can reproduce the older rule
   * (no-new-split off: a touched building need only end connected; escalate off: an exact result always replaces the
   * incumbent) and so prove that the whole-map guard catches what it guards against.
   */
  noSplit?: boolean
  escalate?: boolean
  /** Step cap of the first stage (greedy and its one descent, over all clusters); default FIRST_STEPS. The full pass
   *  applies the same cap, so its first map is firstRepair's. */
  firstCap?: number
}

export interface RefineOptions extends CapOptions {
  /** Yield whenever the step counter crosses the next multiple of slice (default 1000). */
  slice?: number
}

export interface CapResult {
  status: 'none' | 'ok'
  moves: Move[]
  /** Failing anchors and their total shortfall on the final map. */
  viol: number
  short: number
  /** Largest non-fixed building on the final map. */
  maxSize: number
  /** Sizes of the non-fixed buildings over the cap before the repair, in guarded classes too. */
  over: number[]
  movedFiles: number
  movedAtoms: number
  /** Clusters whose exact search ran out of budget. */
  budgetHit: number
  /** Weighted evaluation steps (descents and kicks). */
  lsSteps: number
  /** First-stage steps: greedy candidate evaluations plus the first descent's evaluations, both weighted. */
  firstSteps: number
  /** The counter `total` is compared against (search nodes plus weighted kick evaluations), at the end of the solve. */
  totalSteps: number
  /** The `total` cap stopped a search, descent or kick loop, or the counter ended past it. */
  totalHit: boolean
  /** Key of the first stage's map (greedy then one descent) and of the final map. Their over-cap count is against each
   *  building's limit, so a guarded class adds nothing to it. */
  firstKey: Key5
  finalKey: Key5
  /** 1 when the final map is worse than the first stage's (the whole-map guard fired). */
  guard: 0 | 1
  /** Protected atoms failing rule R before the repair, and those of them held in fixed buildings. */
  bad: string[]
  heldFixed: string[]
  /** Clusters whose result splits a building into new pieces, or leaves a touched building disconnected. */
  splitIllegal: number
  finalIllegal: number
}

/**
 * Step cap of the first stage (firstRepair), greedy evaluations and descent evaluations together. The stage stops before
 * an evaluation that would take it past the cap, so it never runs more. The cap holds the worst first stage the code
 * allows to 300 ms on low-end hardware (three times the slowest CI runner): draw 8/147, the corpus's longest, ran 8,623
 * steps in 60.8 ms on the Windows runner, and 100 ms / (60.8 ms / 8,623 steps) = 14,182 steps. No draw reaches it.
 */
export const FIRST_STEPS = 14_182

/** Weight of one evaluation over a region of n atoms. */
const evalWeight = (n: number): number => Math.ceil(n / 32)
/** What evalW returns for an evaluation the first stage's cap stopped: never read, as the stage ends at once. */
const CUT_KEY: Key5 = [Infinity, Infinity, Infinity, Infinity, Infinity]

const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0)
const less = (x: readonly number[], y: readonly number[]): boolean => {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return false
}
const maxOf = (xs: Iterable<number>): number => {
  let m = 0
  for (const x of xs) if (x > m) m = x
  return m
}
const req = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error('refine: internal lookup missed')
  return v
}

/** The helpers whose defensive arms no solve reaches, for tests that call them directly. */
export const _refineHelpersForTest = { cmp, req, compositions }

/** Every v-subset of xs, in index order. */
function* subsets(xs: readonly number[], v: number, from = 0, acc: number[] = []): Generator<number[], void, unknown> {
  if (acc.length === v) {
    yield acc.slice()
    return
  }
  for (let i = from; i <= xs.length - (v - acc.length); i++) {
    acc.push(xs[i])
    yield* subsets(xs, v, i + 1, acc)
    acc.pop()
  }
}
/** Every split of S into q parts of at least 1. */
function* compositions(q: number, S: number, acc: number[] = []): Generator<number[], void, unknown> {
  if (acc.length === q - 1) {
    if (S >= 1) yield [...acc, S]
    return
  }
  for (let x = 1; x <= S - (q - 1 - acc.length); x++) {
    acc.push(x)
    yield* compositions(q, S - x, acc)
    acc.pop()
  }
}

const drain = (g: Gen<CapResult>): CapResult => {
  let r = g.next()
  while (!r.done) r = g.next()
  return r.value
}

/** The first stage only: greedy, then one descent, capped at FIRST_STEPS steps for the whole stage. */
export function firstRepair(input: CapInput, opts: CapOptions = {}): CapResult {
  return drain(solveCore(input, opts, true, Infinity))
}

/** The full solve, yielding whenever the step counter crosses the next multiple of `slice`. */
export function* refineSteps(input: CapInput, opts: RefineOptions = {}): Generator<void, CapResult, unknown> {
  const slice = opts.slice ?? 1000
  if (!(slice > 0)) throw new RangeError('refine: slice must be positive')
  return yield* solveCore(input, opts, false, slice)
}

/** The full solve in one call. */
export function refineSync(input: CapInput, opts: RefineOptions = {}): CapResult {
  return drain(refineSteps(input, { ...opts, slice: opts.slice ?? Infinity }))
}

interface Score { viol: number; short: number; maxSize: number; capFail: number }
interface Con { anc: number; nf: number; t: number; S: number; fl: Array<Array<[number, number]>> }
interface Entry { L: number[]; f: number; n: number; empty: boolean }
interface TupleOk { rank: number; moves: Array<[number, number]>; f: number; n: number }
type ExactOk = { status: 'ok'; movedFiles: number; movedAtoms: number; moves: Move[] }
type SearchRes = ExactOk | { status: 'budget' } | null

/**
 * What one width of the exact search decides (W 1, then 2), from its answer: 'budget' stops on a spent budget; 'take' keeps an
 * exact answer; 'lost' (width 1 only) records an answer worse than the incumbent and goes on to width 2; 'keep' stops on the
 * incumbent, when width 2 is worse too or, after width 1 lost, finds nothing; 'next' goes on. The two 'keep' cases are the ESC
 * rule's guards: width 2's region adds only buildings that are neither over the cap nor failing R (any such building is a
 * seed of the same cluster), so no generated input has reached them. Exported for the tests that call it directly.
 */
export function exactStep(
  W: number, status: 'ok' | 'budget' | null, resWorse: boolean, w1lost: boolean,
): 'budget' | 'take' | 'lost' | 'keep' | 'next' {
  if (status === 'budget') return 'budget'
  if (status === null) return W === 2 && w1lost ? 'keep' : 'next'
  if (!resWorse) return 'take'
  return W === 1 ? 'lost' : 'keep'
}

function* solveCore(input: CapInput, opts: CapOptions, firstOnly: boolean, slice: number): Gen<CapResult> {
  const { files, owner, dist, adj, kin } = input
  const bmin = input.bMin
  // The chain points root at other assignments (and back) and holds an atom fixed for a while: work on copies.
  const root = input.root.slice()
  const fixed = input.fixed.slice()
  const cap = opts.cap ?? 32
  let budget = opts.budget ?? 3_000_000
  const [rfNum, rfDen] = opts.rfrac ?? [3, 4]
  const rmin = opts.rmin ?? Math.ceil(files.length / 180)
  const LIM = opts.total ?? 500_000
  const CHAINB = opts.chainBudget ?? 3_000_000
  const KICKS = opts.kicks ?? 100
  const FIRST = opts.firstCap ?? FIRST_STEPS
  const NOSPLIT = opts.noSplit ?? true, ESC = opts.escalate ?? true
  const nb = fixed.length

  const afiles: number[][] = Array.from({ length: nb }, () => [])
  owner.forEach((o, i) => { if (o >= 0) afiles[o].push(i) })
  const msz = new Int32Array(nb)
  for (let a = 0; a < nb; a++) msz[a] = afiles[a].length
  const amin = (a: number): string => files[bmin[a]]
  const rootMin = new Map<number, string>()
  for (let a = 0; a < nb; a++) { const m = amin(a), r = root[a], cur = rootMin.get(r); if (cur === undefined || m < cur) rootMin.set(r, m) }
  const roots = [...rootMin.keys()].sort((x, y) => cmp(req(rootMin.get(x)), req(rootMin.get(y))))
  const gi = new Map(roots.map((r, i) => [r, i]))
  const gOf = (r: number): number => req(gi.get(r))
  const atomsOf: number[][] = roots.map(() => [])
  for (let a = 0; a < nb; a++) atomsOf[gOf(root[a])].push(a)
  const gsize = atomsOf.map((as) => as.reduce((s, a) => s + msz[a], 0))
  const gfixed = atomsOf.map((as) => as.some((a) => fixed[a]))
  const gdist = atomsOf.map((as) => dist[as[0]])
  // Capacity guard (GROUPCAP-4), per distance class: when a class's non-fixed buildings hold more files than cap times their
  // count, no assignment brings its over-cap count to 0. Only atoms of non-fixed seed buildings move, each to a non-fixed
  // building of its own distance, and no building is made, so a class's files and its buildings are fixed for the solve.
  // In such a class (G2) a building that starts over cap has no limit and may grow, and every other building's limit is
  // cap: over-cap leaves the key, and no building at or under cap may pass it. Everywhere else the limit is cap, as before.
  const clsFiles = new Map<number, number>(), clsCount = new Map<number, number>()
  for (let g = 0; g < roots.length; g++) {
    if (gfixed[g]) continue
    clsFiles.set(gdist[g], (clsFiles.get(gdist[g]) ?? 0) + gsize[g])
    clsCount.set(gdist[g], (clsCount.get(gdist[g]) ?? 0) + 1)
  }
  const capOf = gsize.map((n, g) => (n > cap && !gfixed[g] && req(clsFiles.get(gdist[g])) > cap * req(clsCount.get(gdist[g])) ? Infinity : cap))

  // Rule R (oracleR.py): an atom is protected when its lead family has at least rmin files, at least rfrac of the atom,
  // and is whole in it; a protected anchor must hold a third of its building and strictly more than any rival family.
  const fixable: Array<[number, number]> = [], heldFixed: string[] = [], bad: string[] = []
  const PROT = new Map<number, number>()
  const tot = new Map<number, number>()
  owner.forEach((o, i) => { if (o >= 0) tot.set(kin[i], (tot.get(kin[i]) ?? 0) + 1) })
  for (let a = 0; a < nb; a++) {
    if (fixed[a] || !afiles[a].length) continue
    const c = new Map<number, number>()
    for (const i of afiles[a]) c.set(kin[i], (c.get(kin[i]) ?? 0) + 1)
    let F = -1, t = 0
    c.forEach((v, f) => { if (v > t || (v === t && f < F)) { t = v; F = f } })
    if (t >= rmin && t * rfDen >= rfNum * afiles[a].length && t === tot.get(F)) PROT.set(a, F)
  }
  for (const [a, F] of PROT) {
    const g = gOf(root[a])
    let own = 0
    const cc = new Map<number, number>()
    for (const b of atomsOf[g]) for (const i of afiles[b]) { if (kin[i] === F) own++; else cc.set(kin[i], (cc.get(kin[i]) ?? 0) + 1) }
    if (!(own * 3 >= gsize[g] && own > maxOf(cc.values()))) {
      bad.push(files[afiles[a][0]])
      if (gfixed[g]) heldFixed.push(files[afiles[a][0]])
      else fixable.push([a, g])
    }
  }
  const over: number[] = []
  for (let g = 0; g < roots.length; g++) if (gsize[g] > capOf[g] && !gfixed[g]) over.push(g)

  const scoreRoots = (nr: readonly number[], only?: ReadonlySet<number>): Score => {
    const gm = new Map<number, number[]>()
    for (let a = 0; a < nb; a++) {
      if (only && !only.has(nr[a])) continue
      let g = gm.get(nr[a])
      if (!g) { g = []; gm.set(nr[a], g) }
      g.push(a)
    }
    let viol = 0, short = 0, maxSize = 0, capFail = 0
    for (const [r, g] of gm) {
      if (g.some((b) => fixed[b])) continue
      let n = 0
      for (const b of g) n += msz[b]
      if (n > maxSize) maxSize = n
      if (n > capOf[gOf(r)]) capFail++
    }
    for (const [a, F] of PROT) {
      const g = gm.get(nr[a])
      if (!g || g.some((b) => fixed[b])) continue
      let own = 0, n = 0
      const cc = new Map<number, number>()
      for (const b of g) for (const i of afiles[b]) { n++; if (kin[i] === F) own++; else cc.set(kin[i], (cc.get(kin[i]) ?? 0) + 1) }
      const s = Math.max(0, n - 3 * own) + Math.max(0, maxOf(cc.values()) + 1 - own)
      if (s) { viol++; short += s }
    }
    return { viol, short, maxSize, capFail }
  }

  // The input's over-cap buildings against cap itself, guarded or not: what the map shows, not what the key counts.
  const overSizes: number[] = []
  for (let g = 0; g < roots.length; g++) if (gsize[g] > cap && !gfixed[g]) overSizes.push(gsize[g])
  if (!fixable.length && !over.length) {
    // Nothing to repair: the map stands as it is.
    const s = scoreRoots(root)
    const k: Key5 = [s.capFail, s.viol, s.short, 0, 0]
    return {
      status: 'none', moves: [], viol: s.viol, short: s.short, maxSize: s.maxSize, over: overSizes, movedFiles: 0, movedAtoms: 0,
      budgetHit: 0, lsSteps: 0, firstSteps: 0, totalSteps: 0, totalHit: false, firstKey: k, finalKey: k.slice() as Key5, guard: 0, bad, heldFixed, splitIllegal: 0, finalIllegal: 0,
    }
  }
  const seeds = new Set(over)
  for (const [, h] of fixable) seeds.add(h)
  const win = (s: number, W: number): number[] => {
    const same: number[] = []
    for (let g = 0; g < roots.length; g++) if (gdist[g] === gdist[s]) same.push(g)
    const k = same.indexOf(s)
    return same.slice(Math.max(0, k - W), k + W + 1)
  }
  // Seeds whose widest windows (width 2) share a building form one cluster; each cluster is its own region, widened alone.
  const sl = [...seeds].sort((x, y) => x - y), cl = sl.map((_, i) => i)
  const fd = (i: number): number => (cl[i] === i ? i : (cl[i] = fd(cl[i])))
  for (let i = 0; i < sl.length; i++) for (let j = i + 1; j < sl.length; j++) { const w = new Set(win(sl[i], 2)); if (win(sl[j], 2).some((g) => w.has(g))) cl[fd(j)] = fd(i) }
  const clusters = new Map<number, number[]>()
  sl.forEach((s, i) => { const r = fd(i); let c = clusters.get(r); if (!c) { c = []; clusters.set(r, c) } c.push(s) })

  // Step counters. work: this cluster's exact search (against budget); gsteps: search nodes and kick evaluations for the
  // whole solve (against total); lsSteps: weighted evaluations; firstSteps: the first stage; ticks: everything, for yields.
  let work = 0, lsSteps = 0, gsteps = 0, firstSteps = 0, ticks = 0, nextYield = slice
  let inKicks = false, firstStage = false, firstCut = false
  let SLK = new Map<number, number>()
  /** The cluster graph (nbG) of the cluster being refined: set before its first search. */
  let CLG: Map<number, Set<number>> | null = null
  // Typed by its initializer, not narrowed to null: it is set inside the stage closure, which the checker does not
  // follow, so a narrowed null made the cast after the loop (fm below) a type error.
  let firstMv = null as Move[] | null
  const pace = (): void => { nextYield = (Math.floor(ticks / slice) + 1) * slice }
  // TOTAL: past `total` steps for the whole solve, every search, descent and kick loop stops.
  let totalHit = false
  const overTotal = (): boolean => {
    if (gsteps > LIM) { totalHit = true; return true }
    return false
  }
  // One search node: counts against the cluster budget, then (only within it) against the whole-solve total.
  const nodeOver = (): boolean => { ticks++; if (++work > budget) return true; gsteps++; return overTotal() }

  // The search reads the map through root, atomsOf and gsize; setState points them at another assignment (and back).
  const setState = (nr: readonly number[]): void => {
    for (let g = 0; g < roots.length; g++) atomsOf[g] = []
    for (let a = 0; a < nb; a++) { root[a] = nr[a]; atomsOf[gOf(nr[a])].push(a) }
    for (let g = 0; g < roots.length; g++) { let s = 0; for (const a of atomsOf[g]) s += msz[a]; gsize[g] = s }
  }
  const applied = root.slice(), appliedF = root.slice()
  let fFiles = 0, fAtoms = 0
  const RA_ALL = (nr: readonly number[], r0: readonly number[]): Move[] => { const mv: Move[] = []; for (let a = 0; a < nb; a++) if (nr[a] !== r0[a]) mv.push([a, nr[a]]); return mv }
  const regionOf = (cs: readonly number[], W: number): number[] => { const r = new Set(cs); for (const s of cs) for (const g of win(s, W)) r.add(g); return [...r].sort((x, y) => x - y) }
  const filesOf = (mv: readonly Move[]): number => mv.reduce((s, [a]) => s + msz[a], 0)

  const movesAll: Move[] = [], movesFirst: Move[] = []
  let movedFiles = 0, movedAtoms = 0, budgetHit = 0, splitIllegal = 0, finalIllegal = 0

  for (const cs of clusters.values()) {
    work = 0
    const reg2 = regionOf(cs, 2), seedSet = new Set(cs), only = new Set(reg2.map((g) => roots[g]))
    const rootC = root.slice()
    // The cluster graph: links between region atoms, plus a chain through each distance class in name order.
    const RA2 = reg2.flatMap((g) => atomsOf[g]).sort((x, y) => cmp(amin(x), amin(y)))
    const nbG = new Map(RA2.map((a): [number, Set<number>] => [a, new Set()]))
    for (const a of RA2) for (const [o] of adj[a]) if (nbG.has(o)) req(nbG.get(a)).add(o)
    {
      const byd = new Map<number, number[]>()
      for (const a of RA2) { let q = byd.get(dist[a]); if (!q) { q = []; byd.set(dist[a], q) } q.push(a) }
      byd.forEach((q) => { for (let j = 1; j < q.length; j++) { req(nbG.get(q[j - 1])).add(q[j]); req(nbG.get(q[j])).add(q[j - 1]) } })
    }
    const regionMembers = (nr: readonly number[], r: number): number[] => RA2.filter((a) => nr[a] === r)
    const connR = (nr: readonly number[], r: number): boolean => {
      const X = regionMembers(nr, r)
      if (X.length <= 1) return X.length === 1
      const set = new Set(X), seen = new Set([X[0]]), st = [X[0]]
      while (st.length) { const x = req(st.pop()); for (const y of req(nbG.get(x))) if (set.has(y) && !seen.has(y)) { seen.add(y); st.push(y) } }
      return seen.size === X.length
    }
    const piecesR = (nr: readonly number[], r: number): number => {
      const X = regionMembers(nr, r), set = new Set(X), seen = new Set<number>()
      let n = 0
      for (const s0 of X) {
        if (seen.has(s0)) continue
        n++
        const st = [s0]
        seen.add(s0)
        while (st.length) { const x = req(st.pop()); for (const y of req(nbG.get(x))) if (set.has(y) && !seen.has(y)) { seen.add(y); st.push(y) } }
      }
      return n
    }
    const touchedBy = (nr: readonly number[]): Set<number> => { const t = new Set<number>(); for (const a of RA2) if (nr[a] !== rootC[a]) { t.add(nr[a]); t.add(rootC[a]) } return t }
    // No new split: no building a move touches may end in more pieces than it started with (at least 1).
    const nosplitOk = (nr: readonly number[]): boolean => { for (const r of touchedBy(nr)) if (piecesR(nr, r) > Math.max(1, piecesR(rootC, r))) return false; return true }
    const strictOk = (nr: readonly number[]): boolean => { for (const r of touchedBy(nr)) if (!connR(nr, r)) return false; return true }
    CLG = nbG
    const legal = (mv: readonly Move[]): boolean => { const nr = rootC.slice(); for (const [a, r] of mv) nr[a] = r; return strictOk(nr) }
    const keyOf = (mv: readonly Move[], reg: readonly number[]): Key6 => {
      const nr = applied.slice()
      for (const [a, r] of mv) nr[a] = r
      const s = scoreRoots(nr, only)
      const RAr = reg.flatMap((g) => atomsOf[g]).sort((x, y) => cmp(amin(x), amin(y))), ix = new Map(RAr.map((a, i) => [a, i]))
      let nFiles = 0, rank = 0
      for (const [a, r] of mv) { nFiles += msz[a]; rank += req(ix.get(a)) * reg.length + reg.indexOf(gOf(r)) }
      return [s.capFail, s.viol, s.short, nFiles, mv.length, rank]
    }

    // Greedy incumbent: while a seed is over the cap, move one of its atoms (the seed stays connected and non-empty) into an
    // adjacent region building of the same distance that is not fixed and has room; pick the move with the least (failing
    // anchors, shortfall), then an atom that clears the excess with the fewest files, else the largest atom.
    function* greedy(): Gen<Move[]> {
      const reg = reg2, RAr = reg.flatMap((g) => atomsOf[g]).sort((x, y) => cmp(amin(x), amin(y)))
      const nb2 = new Map(RAr.map((a): [number, Set<number>] => [a, new Set()]))
      for (const a of RAr) for (const [o] of adj[a]) if (nb2.has(o)) req(nb2.get(a)).add(o)
      const byd = new Map<number, number[]>()
      for (const a of RAr) { let q = byd.get(dist[a]); if (!q) { q = []; byd.set(dist[a], q) } q.push(a) }
      byd.forEach((q) => { for (let j = 1; j < q.length; j++) { req(nb2.get(q[j - 1])).add(q[j]); req(nb2.get(q[j])).add(q[j - 1]) } })
      const where = new Map<number, number>()
      for (const g of reg) for (const a of atomsOf[g]) where.set(a, g)
      const size = new Map(reg.map((g) => [g, gsize[g]])), mv = new Map<number, number>()
      const sizeAt = (g: number): number => req(size.get(g))
      const conn = (as: readonly number[]): boolean => {
        if (as.length <= 1) return true
        const set = new Set(as), seen = new Set([as[0]]), st = [as[0]]
        while (st.length) { const x = req(st.pop()); for (const y of req(nb2.get(x))) if (set.has(y) && !seen.has(y)) { seen.add(y); st.push(y) } }
        return seen.size === set.size
      }
      const w = evalWeight(RAr.length)
      firstStage = true
      grow: for (let iter = 0; iter < 400 && !firstCut; iter++) {
        const g = cs.filter((s) => !gfixed[s] && sizeAt(s) > capOf[s])[0]
        if (g === undefined) break
        const here = RAr.filter((a) => where.get(a) === g), ex = sizeAt(g) - capOf[g]
        let best = null as { kk: Key6; i: number; h: number } | null
        for (const i of here) {
          if (fixed[i] || here.length === 1) continue
          const dests = new Set<number>()
          for (const y of req(nb2.get(i))) { const h = req(where.get(y)); if (h !== g && !gfixed[h] && gdist[h] === dist[i] && sizeAt(h) + msz[i] <= capOf[h]) dests.add(h) }
          // The connectivity check costs a pass over the building, so it runs only for an atom with somewhere to go: the
          // step count then bounds this loop's work too (a building with no neighbour costs one pass, not one per atom).
          if (!dests.size || !conn(here.filter((x) => x !== i))) continue
          for (const h of dests) {
            // A candidate evaluation costs what a descent evaluation costs; the first stage stops before one would pass its cap.
            if (firstSteps + w > FIRST) { firstCut = true; break grow }
            ticks += w; firstSteps += w
            const t = new Map(mv)
            t.set(i, roots[h])
            const k = keyOf([...t], reg)
            const kk: Key6 = [k[1], k[2], msz[i] >= ex ? 0 : 1, msz[i] >= ex ? msz[i] : -msz[i], i, h]
            if (!best || less(kk, best.kk)) best = { kk, i, h }
            if (ticks >= nextYield) { pace(); yield }
          }
        }
        if (!best) break
        mv.set(best.i, roots[best.h]); where.set(best.i, best.h)
        size.set(g, sizeAt(g) - msz[best.i]); size.set(best.h, sizeAt(best.h) + msz[best.i])
      }
      return yield* improve(RAr, nb2, where)
    }

    // Descent from the greedy state: single moves, then pair moves, of seed atoms to an adjacent non-fixed region building of
    // their distance; the cap holds after every step, every building stays connected and non-empty, and a step is taken
    // only when it lowers (over-cap buildings, failing anchors, shortfall, files moved, atoms moved).
    function* improve(RAr: readonly number[], nb2: ReadonlyMap<number, ReadonlySet<number>>, where: Map<number, number>): Gen<Move[]> {
      const reg = reg2, home = new Map<number, number>()
      for (const g of reg) for (const a of atomsOf[g]) home.set(a, g)
      const at = (a: number): number => req(where.get(a))
      const mova = RAr.filter((a) => !fixed[a] && seedSet.has(req(home.get(a))))
      const fam = new Map(RAr.map((a): [number, Map<number, number>] => { const c = new Map<number, number>(); for (const i of afiles[a]) c.set(kin[i], (c.get(kin[i]) ?? 0) + 1); return [a, c] }))
      const ancs = RAr.filter((a) => PROT.has(a))
      const regFixed = new Map(reg.map((g) => [g, gfixed[g]]))
      const movesNow = (): Move[] => mova.filter((a) => where.get(a) !== home.get(a)).map((a): Move => [a, roots[at(a)]])
      const evalW = (): Key5 => {
        const w = evalWeight(RAr.length)
        // In the first stage, an evaluation that would pass the cap is not run: the stage is cut, and the caller drops the key.
        if (firstStage) { if (firstSteps + w > FIRST) { firstCut = true; return CUT_KEY } firstSteps += w }
        lsSteps += w; ticks += w; if (inKicks) gsteps += w
        const sz = new Map(reg.map((g) => [g, 0])), ff = new Map(reg.map((g): [number, Map<number, number>] => [g, new Map()]))
        for (const a of RAr) { const g = at(a); sz.set(g, req(sz.get(g)) + msz[a]); const m = req(ff.get(g)); for (const [f, v] of req(fam.get(a))) m.set(f, (m.get(f) ?? 0) + v) }
        let capFail = 0, viol = 0, short = 0
        for (const g of reg) if (!regFixed.get(g) && req(sz.get(g)) > capOf[g]) capFail++
        for (const a of ancs) {
          const g = at(a)
          if (regFixed.get(g)) continue
          const F = req(PROT.get(a)), m = req(ff.get(g)), own = req(m.get(F))
          let rc = 0
          for (const [f, v] of m) if (f !== F && v > rc) rc = v
          const s = Math.max(0, req(sz.get(g)) - 3 * own) + Math.max(0, rc + 1 - own)
          if (s) { viol++; short += s }
        }
        let nFiles = 0, n = 0
        // Branchless on purpose: V8 counts an unbraced loop-body if from the enclosing function, so the coverage remap
        // gave its implicit else a negative count.
        for (const a of mova) { const d = Number(where.get(a) !== home.get(a)); nFiles += d * msz[a]; n += d }
        return [capFail, viol, short, nFiles, n]
      }
      const sizeOf = (g: number): number => { let s = 0; for (const a of RAr) if (where.get(a) === g) s += msz[a]; return s }
      const conn = (as: readonly number[]): boolean => {
        if (as.length <= 1) return true
        const set = new Set(as), seen = new Set([as[0]]), st = [as[0]]
        while (st.length) { const x = req(st.pop()); for (const y of req(nb2.get(x))) if (set.has(y) && !seen.has(y)) { seen.add(y); st.push(y) } }
        return seen.size === set.size
      }
      const movesOf = (i: number): number[] => {
        const g = at(i)
        const ds = new Set<number>()
        for (const y of req(nb2.get(i))) { const h = at(y); if (h !== g && !regFixed.get(h) && gdist[h] === dist[i]) ds.add(h) }
        // As in greedy: the connectivity pass only for an atom with somewhere to go.
        if (!ds.size) return []
        const rest = RAr.filter((a) => a !== i && where.get(a) === g)
        if (!rest.length || !conn(rest)) return []
        return [...ds]
      }
      // The stage was cut before this cluster's descent could start, or its first evaluation would pass the cap: its first
      // map is the greedy state. The full pass goes on from that same map (kicks, then the exact search), so it starts from
      // exactly what firstRepair showed; its own first evaluation runs outside the stage.
      let cur = firstCut ? CUT_KEY : evalW()
      if (firstCut) { firstStage = false; firstMv = movesNow(); if (firstOnly) return firstMv; cur = evalW() }
      if (ticks >= nextYield) { pace(); yield }
      function* descend(): Gen<void> {
        for (let it = 0; it < 200 && (!inKicks || !overTotal()); it++) {
          let best = null as { k: Key5; ms: Array<[number, number]> } | null
          for (const i of mova) for (const h of movesOf(i)) {
            const g = at(i)
            if (sizeOf(h) + msz[i] > capOf[h] && !(cur[0] && sizeOf(g) > capOf[g])) continue
            where.set(i, h)
            const k = evalW()
            where.set(i, g)
            if (firstStage && firstCut) return
            if (less(k, cur) && (!best || less(k, best.k))) best = { k, ms: [[i, h]] }
            if (ticks >= nextYield) { pace(); yield }
          }
          if (!best) for (const i of mova) for (const h of movesOf(i)) {
            const g = at(i)
            where.set(i, h)
            for (const j of mova) {
              if (j <= i) continue
              for (const h2 of movesOf(j)) {
                const g2 = at(j)
                where.set(j, h2)
                if ((sizeOf(h) <= capOf[h] && sizeOf(h2) <= capOf[h2]) || cur[0]) {
                  const k = evalW()
                  if (firstStage && firstCut) { where.set(j, g2); where.set(i, g); return }
                  if (less(k, cur) && (!best || less(k, best.k))) best = { k, ms: [[i, h], [j, h2]] }
                  if (ticks >= nextYield) { pace(); yield }
                }
                where.set(j, g2)
              }
            }
            where.set(i, g)
          }
          if (!best) break
          for (const [i, h] of best.ms) where.set(i, h)
          cur = best.k
        }
      }
      // The first stage ends with one descent.
      inKicks = false
      if (firstStage) {
        yield* descend()
        firstStage = false
        firstMv = movesNow()
      }
      if (firstOnly) return firstMv as Move[]
      // Kicks (iterated descent): KICKS times, apply 1 to 4 random legal moves (cap ignored) to the best state and descend
      // again; keep the result only when it is better. The generator is seeded by the cluster, so the output is deterministic.
      let rng = 0x9e3779b9 ^ ((cs[0] * 2654435761) >>> 0)
      const rand = (n: number): number => { rng ^= rng << 13; rng >>>= 0; rng ^= rng >>> 17; rng ^= rng << 5; rng >>>= 0; return rng % n }
      for (let kick = 0; kick < KICKS && cur[0] + cur[1] + cur[2] > 0 && !overTotal(); kick++) {
        inKicks = true
        const save = new Map(where), saveK = cur, nk = 1 + rand(4)
        for (let q = 0; q < nk; q++) {
          const i = mova[rand(mova.length)], ms = movesOf(i)
          if (ms.length) where.set(i, ms[rand(ms.length)])
        }
        cur = evalW()
        if (ticks >= nextYield) { pace(); yield }
        yield* descend()
        if (!less(cur, saveK)) { for (const [a, g] of save) where.set(a, g); cur = saveK }
      }
      return movesNow()
    }

    let inc: Move[] = yield* greedy()
    let incK = keyOf(inc, reg2), done = firstOnly, hit = false
    const offer = (mv: Move[], reg: readonly number[]): void => { const k = keyOf(mv, reg); if (less(k, incK)) { inc = mv; incK = k } }

    // Exact search, width 1 then width 2 (oracleR2's rule: width 2 only when width 1 cannot meet R). An exact R-hard result
    // is the referee's choice at its width (viol 0, cap met), so it replaces the incumbent, except under the escape rule.
    let w1lost = false
    for (const W of firstOnly ? [] : [1, 2]) {
      const reg = regionOf(cs, W)
      SLK = new Map()
      const res = yield* search(reg, W, seedSet)
      const ok = res !== null && res.status === 'ok' ? res : null
      // ESC: an exact result worse than the incumbent on (cap, viol, short, files, atoms) does not replace it.
      const resWorse = ok !== null && ESC && less(incK.slice(0, 5), keyOf(ok.moves, reg2).slice(0, 5))
      const step = exactStep(W, res === null ? null : res.status, resWorse, w1lost)
      if (step === 'lost') { w1lost = true; offer((ok as ExactOk).moves, reg2); continue }
      if (step === 'take') { inc = (ok as ExactOk).moves; incK = keyOf(inc, reg) }
      if (step === 'budget') hit = true
      if (step !== 'next') { done = true; break }
    }

    if (!done) {
      // Soft phase at width 2 (width 2 cannot meet R). An allowance S_a lets anchor a fall short of R by at most S_a.
      const ancs = reg2.filter((g) => !gfixed[g]).flatMap((g) => atomsOf[g]).filter((a) => PROT.has(a))
      const probe = function* (alw: Array<[number, number]>): Gen<SearchRes> {
        SLK = new Map(alw)
        const res = yield* search(reg2, 2, seedSet)
        SLK = new Map()
        if (res && res.status === 'budget') { hit = true; return null }
        if (res && res.status === 'ok') offer(res.moves, reg2)
        return res
      }
      // (a) The fewest failing anchors: width 2 failing proves at least 1; the incumbent proves at most its own count;
      // every release set smaller than that is tried with an unbounded allowance.
      let vstar = incK[0] ? Infinity : incK[1]
      let Qs: number[][] = []
      for (let v = 1; v < Math.min(vstar, ancs.length + 1) && !hit; v++) {
        for (const Q of subsets(ancs, v)) {
          const r = yield* probe(Q.map((a): [number, number] => [a, 1e9]))
          if (hit) break
          if (r) { Qs.push(Q); vstar = v }
        }
        if (Qs.length) break
      }
      // A conditional, not an if: right after a loop that breaks, V8 gives an if a smaller count than its own body, and
      // the coverage remap turned the difference into a negative implicit else.
      Qs = !hit && vstar !== Infinity && !Qs.length ? [...subsets(ancs, vstar)] : Qs
      // (b) The least total shortfall over the release sets of size v*: for each set, is a total below the best so far
      // feasible (some split into allowances of at least 1 each)? If so, bisect down to its least feasible total.
      const feasAt = function* (Q: readonly number[], S: number): Gen<boolean> {
        for (const sig of compositions(Q.length, S)) {
          const r = yield* probe(Q.map((a, j): [number, number] => [a, sig[j]]))
          if (hit) return false
          if (r) return true
        }
        return false
      }
      for (const Q of Qs) {
        if (hit || incK[0] || incK[1] < vstar) break
        let hi = incK[2] - 1, lo = Q.length
        if (hi < lo) continue
        if (!(yield* feasAt(Q, hi))) continue
        hi = Math.min(hi, incK[2])
        while (lo < hi && !hit) { const mid = (lo + hi) >> 1; if (yield* feasAt(Q, mid)) hi = Math.min(mid, incK[2]); else lo = mid + 1 }
      }
      // (c) Tie probe: the bisection only looks below the incumbent's total, so an incumbent that already has the least
      // total was never compared with the fewest-files layout at that total. Probe every release set of size v* with every
      // allowance split of the least total; the exact search returns the fewest files (then atoms, rank) for each.
      const tieProbe = !hit && !incK[0] && incK[1] === vstar && vstar !== Infinity
      if (tieProbe) {
        const Sst = incK[2]
        for (const Q of Qs) {
          if (hit || Sst < Q.length) continue
          for (const sig of compositions(Q.length, Sst)) { yield* probe(Q.map((a, j): [number, number] => [a, sig[j]])); if (hit) break }
        }
      }
    }
    SLK = new Map()

    // Ejection chain, run when the exact search hit its budget and the incumbent still fails R or the cap: in a building g
    // holding two or more whole-family anchors, relocate one anchor a to another building h (adjacent, same distance, not
    // fixed, with room, a leading there and h's anchors still leading), hold a there, then repair by the exact R-hard search
    // over G1 = {g} + the cluster's over-cap seeds, then each remaining seed alone. Each sub-search has chainBudget steps.
    // The chain replaces the incumbent only when it is strictly better and splits no building.
    if (hit && (incK[0] || incK[1])) {
      const root0 = root.slice(), steps0 = work, b0 = budget
      const sub = function* (nr: number[], sseeds: number[]): Gen<boolean> {
        setState(nr)
        let res: SearchRes = null
        for (const W of [1, 2]) { work = 0; budget = CHAINB; res = yield* search(regionOf(sseeds, W), W, new Set(sseeds)); if (res) break }
        if (res && res.status === 'ok') { for (const [a, r] of res.moves) nr[a] = r; return true }
        return false
      }
      const overNow = cs.filter((s) => !gfixed[s] && gsize[s] > capOf[s])
      const cands: Array<[number, number, number, Key6]> = []
      for (const g of cs) {
        const an = atomsOf[g].filter((a) => PROT.has(a))
        if (an.length < 2) continue
        for (const a of an) {
          const hs = new Set<number>()
          for (const [o] of adj[a]) { const h = gOf(root[o]); if (h !== g && reg2.includes(h)) hs.add(h) }
          for (const h of [...hs].sort((x, y) => x - y)) {
            if (gfixed[h] || gdist[h] !== dist[a] || gsize[h] + msz[a] > capOf[h]) continue
            const nr = root0.slice()
            nr[a] = roots[h]
            const s = scoreRoots(nr, new Set([roots[h]]))
            if (s.viol) continue
            cands.push([a, g, h, keyOf([[a, roots[h]]], reg2)])
          }
        }
      }
      // The best other building first: the least key of the relocation alone. Keys never tie, since their rank is
      // ix(a) * |reg2| + index(h), one value per (anchor, building) pair.
      cands.sort((x, y) => (less(x[3], y[3]) ? -1 : +less(y[3], x[3])))
      for (const [a, g, h] of cands) {
        const nr = root0.slice()
        nr[a] = roots[h]
        const fx0 = fixed[a]
        fixed[a] = true
        const G1 = [...new Set([g, ...overNow])].sort((x, y) => x - y)
        yield* sub(nr, G1)
        for (const s of cs) if (!G1.includes(s)) yield* sub(nr, [s])
        fixed[a] = fx0
        setState(root0)
        const mv = RA_ALL(nr, root0)
        if (!NOSPLIT || nosplitOk(nr)) offer(mv, reg2)
        if (!incK[0] && !incK[1] && !incK[2]) break
      }
      work = steps0; budget = b0
    }

    if (hit) budgetHit++
    if (NOSPLIT) { const nr = rootC.slice(); for (const [a, r] of inc) nr[a] = r; splitIllegal += Number(!nosplitOk(nr)) }
    if (!legal(inc)) finalIllegal++
    const fm = firstMv as Move[]
    for (const [a, r] of fm) appliedF[a] = r
    for (const m of fm) movesFirst.push(m)
    fFiles += filesOf(fm); fAtoms += fm.length
    firstMv = null
    for (const [a, r] of inc) applied[a] = r
    for (const m of inc) movesAll.push(m)
    movedAtoms += inc.length; movedFiles += filesOf(inc)
  }

  const fin = scoreRoots(applied), f0 = scoreRoots(appliedF)
  const firstKey: Key5 = [f0.capFail, f0.viol, f0.short, fFiles, fAtoms]
  const finalKey: Key5 = [fin.capFail, fin.viol, fin.short, movedFiles, movedAtoms]
  // Whole-map guard: a pass that ends worse than its own first stage is a bug (the no-new-split rule and the W1 escape remove
  // the known cause), so it is a safety net only: when it fires, the first stage's map is the answer.
  const guard: 0 | 1 = less(firstKey, finalKey) ? 1 : 0
  if (guard) {
    return {
      status: 'ok', moves: movesFirst, viol: f0.viol, short: f0.short, maxSize: f0.maxSize, over: overSizes, movedFiles: fFiles, movedAtoms: fAtoms,
      budgetHit, lsSteps, firstSteps, totalSteps: gsteps, totalHit: totalHit || overTotal(), firstKey, finalKey: firstKey.slice() as Key5, guard, bad,
      heldFixed, splitIllegal, finalIllegal,
    }
  }
  return {
    status: 'ok', moves: movesAll, viol: fin.viol, short: fin.short, maxSize: fin.maxSize, over: overSizes, movedFiles, movedAtoms,
    budgetHit, lsSteps, firstSteps, totalSteps: gsteps, totalHit: totalHit || overTotal(), firstKey, finalKey, guard, bad, heldFixed,
    splitIllegal, finalIllegal,
  }

  // Exact search over a region (atoms added in name order): the least (files, atoms, rank) move set that meets the cap and
  // rule R (or the soft allowances in SLK) and splits no building. Returns null when none exists, 'budget' past a limit.
  function* search(reg: readonly number[], W: number, seedSet: ReadonlySet<number>): Gen<SearchRes> {
    void W
    const R = reg.length
    const RA = reg.flatMap((g) => atomsOf[g]).sort((x, y) => cmp(amin(x), amin(y)))
    const NA = RA.length, idx = new Map(RA.map((a, i) => [a, i]))
    const cur = RA.map((a) => reg.indexOf(gOf(root[a])))
    const sz = RA.map((a) => msz[a])
    const nbr: Array<Set<number>> = RA.map(() => new Set())
    // Every search, the chain's sub-searches included, runs inside its cluster's width-2 region (its seeds are cluster
    // seeds, and no move takes an atom out of the region's buildings), so it reads the one cluster graph, cut to its atoms.
    const clg = CLG as Map<number, Set<number>>
    RA.forEach((a, i) => { for (const y of req(clg.get(a))) { const yi = idx.get(y); if (yi !== undefined) nbr[i].add(yi) } })
    const rfix = reg.map((g) => gfixed[g]), rdist = reg.map((g) => gdist[g]), rcap = reg.map((g) => capOf[g])
    // Only atoms of the seed buildings (over the cap, or failing the rule) may leave; the other region buildings only receive.
    const movable = RA.map((a, i) => !fixed[a] && seedSet.has(reg[cur[i]]))
    // Per protected anchor (not in a fixed building): its family's size t, its allowance S, and every other family's count
    // per atom (fl, as [family index, count]).
    const cons: Con[] = []
    RA.forEach((anc, ai) => {
      if (!PROT.has(anc) || rfix[cur[ai]]) return
      const F = req(PROT.get(anc))
      let t = 0
      for (const i of afiles[anc]) if (kin[i] === F) t++
      const key = RA.map((a) => { const c = new Map<number, number>(); for (const i of afiles[a]) if (kin[i] !== F) c.set(kin[i], (c.get(kin[i]) ?? 0) + 1); return c })
      const fam = new Map<number, number>()
      for (const m of key) for (const f of m.keys()) if (!fam.has(f)) fam.set(f, fam.size)
      cons.push({ anc: ai, nf: fam.size, t, S: SLK.get(anc) ?? 0, fl: key.map((m) => [...m].map(([f, v]): [number, number] => [req(fam.get(f)), v])) })
    })
    // Soft rule R: an anchor with allowance c.S may fall short of R by at most c.S, its shortfall being
    // max(0, n - 3t) + max(0, rc + 1 - t); both terms only grow as its building gains atoms, so every partial check stays a bound.
    const shortOf = (c: Con, n: number, a: ArrayLike<number>): number => { let rc = 0; for (let f = 0; f < c.nf; f++) if (a[f] > rc) rc = a[f]; return Math.max(0, n - 3 * c.t) + Math.max(0, rc + 1 - c.t) }
    // Decomposed exact search. Only seed atoms move, so a solution is: per seed, the set L of its atoms that leave, then a
    // destination for every leaving atom. Step 1 lists, per seed, every leave set that passes conditions any solution must meet
    // (arrivals only add files and rival families, so they never repair a cap or rule-R failure). Step 2 walks combinations of
    // one leave set per seed in (files, atoms) order. Step 3 finds, for a combination, the destinations with the smallest rank
    // that satisfy every constraint exactly. The first (files, atoms) level with a feasible combination is the optimum.
    const atomsIn: number[][] = Array.from({ length: R }, () => [])
    RA.forEach((_, i) => atomsIn[cur[i]].push(i))
    const seedsR: number[] = []
    for (let g = 0; g < R; g++) if (seedSet.has(reg[g])) seedsR.push(g)
    const isSeed = new Array<boolean>(R).fill(false)
    for (const g of seedsR) isSeed[g] = true
    const multi = seedsR.length > 1
    const consIdx = new Map(cons.map((c, ci) => [c.anc, ci]))
    // Rule R over an atom set: every protected anchor in it holds at least a third and strictly more than any rival family.
    const tmp = cons.map((c) => new Int32Array(c.nf))
    const ruleOk = (X: readonly number[], n: number): boolean => {
      for (const i of X) {
        const ci = consIdx.get(i)
        if (ci === undefined) continue
        const c = cons[ci], t = tmp[ci]
        if (c.S) { t.fill(0); for (const j of X) for (const [f, v] of c.fl[j]) t[f] += v; if (shortOf(c, n, t) > c.S) return false; continue }
        if (3 * c.t < n) return false
        t.fill(0)
        for (const j of X) for (const [f, v] of c.fl[j]) { t[f] += v; if (t[f] >= c.t) return false }
      }
      return true
    }
    const pieces = (X: readonly number[]): number[][] => {
      const inX = new Set(X), seen = new Set<number>(), out: number[][] = []
      for (const s0 of X) {
        if (seen.has(s0)) continue
        const c = [s0]
        seen.add(s0)
        for (let k = 0; k < c.length; k++) for (const y of nbr[c[k]]) if (inX.has(y) && !seen.has(y)) { seen.add(y); c.push(y) }
        out.push(c)
      }
      return out
    }
    const S0 = new Array<number>(R).fill(0)
    RA.forEach((_, i) => (S0[cur[i]] += sz[i]))
    const bcomp = new Array<number>(R).fill(1)
    if (NOSPLIT) for (let g = 0; g < R; g++) bcomp[g] = Math.max(1, pieces(atomsIn[g]).length)
    // No new split: a building may end in no more pieces than it started with (without the rule: in one piece).
    const pieceOk = (X: readonly number[], g: number): boolean => pieces(X).length <= bcomp[g]
    // canGo[i]: some destination could take atom i (a non-seed building with room whose anchors still lead with i in it, and i
    // leading there if i is an anchor; or another seed, whose final content is not known yet). Arrivals only add, so this is
    // necessary.
    const canGo = RA.map((_, i) => {
      if (!movable[i]) return false
      for (let h = 0; h < R; h++) {
        if (h === cur[i] || rfix[h] || rdist[h] !== rdist[cur[i]]) continue
        if (isSeed[h]) return true
        if (S0[h] + sz[i] <= rcap[h] && ruleOk([...atomsIn[h], i], S0[h] + sz[i])) return true
      }
      return false
    })
    const BUDGET: SearchRes = { status: 'budget' }

    // Step 1: one seed's leave sets with at most B files leaving, sorted by (files, atoms).
    function* enumSeed(s: number, B: number): Gen<Entry[] | null> {
      // Atoms that cannot leave come first, then anchors, so a broken rule shows early.
      const M = [...atomsIn[s]].sort((a, b) => ((canGo[a] ? 1 : 0) - (canGo[b] ? 1 : 0)) || ((consIdx.has(b) ? 1 : 0) - (consIdx.has(a) ? 1 : 0)))
      const m = M.length, totS = S0[s]
      const L: number[] = [], keep: number[] = [], lst: Entry[] = []
      // Rule R, necessary form on the atoms kept so far: a kept anchor needs 3t >= the kept files, and no rival family over
      // the kept atoms may reach t (both only get worse as more atoms are kept).
      const keptBad = (): boolean => {
        let ks = 0
        for (const x of keep) ks += sz[x]
        for (const i of keep) {
          const ci = consIdx.get(i)
          if (ci === undefined) continue
          const c = cons[ci], t = tmp[ci]
          if (c.S) { t.fill(0); for (const j of keep) for (const [f, v] of c.fl[j]) t[f] += v; if (shortOf(c, ks, t) > c.S) return true; continue }
          if (3 * c.t < ks) return true
          t.fill(0)
          for (const j of keep) for (const [f, v] of c.fl[j]) { t[f] += v; if (t[f] >= c.t) return true }
        }
        return false
      }
      const outAdj = new Uint8Array(NA), otherSeedAdj = new Uint8Array(NA)
      for (const i of M) {
        outAdj[i] = [...nbr[i]].some((y) => cur[y] !== s && !rfix[cur[y]]) ? 1 : 0
        otherSeedAdj[i] = [...nbr[i]].some((y) => cur[y] !== s && isSeed[cur[y]]) ? 1 : 0
      }
      function* rec(k: number, lf: number): Gen<boolean> {
        if (nodeOver()) return false
        if (ticks >= nextYield) { pace(); yield }
        if (lf > B) return true
        if (totS - lf - M.slice(k).reduce((acc, x) => acc + (canGo[x] ? sz[x] : 0), 0) > rcap[s]) return true
        if (k === m) {
          // Rule R on the kept atoms needs no check here: keptBad passed when the last of them was kept, on these same atoms.
          if (!keep.length && !multi) return true
          if (keep.length && !pieceOk(keep, s)) {
            if (!multi) return true
            for (const c of pieces(keep)) if (!c.some((x) => otherSeedAdj[x])) return true
          }
          // A leaving piece that touches no other open building (an orphan) can only end in a building whose base is empty, so
          // in a seed that empties: alone, a seed has none to empty. With several seeds, partialOk's connectivity check makes the
          // same refusal, since every other building holds atoms in those searches (the input's map, or it with one anchor moved
          // out of a building that keeps another).
          if (!multi) for (const c of pieces(L)) if (!c.some((x) => outAdj[x])) return true
          lst.push({ L: L.slice(), f: lf, n: L.length, empty: !keep.length })
          return true
        }
        const i = M[k]
        keep.push(i)
        if (!keptBad()) { if (!(yield* rec(k + 1, lf))) return false }
        keep.pop()
        if (canGo[i]) { L.push(i); if (!(yield* rec(k + 1, lf + sz[i]))) return false; L.pop() }
        return true
      }
      if (!(yield* rec(0, 0))) return null
      lst.sort((x, y) => x.f - y.f || x.n - y.n)
      return lst
    }

    // Step 3: destinations for one combination, smallest rank, exact constraints.
    const fin = new Int32Array(NA), leavingMark = new Uint8Array(NA)
    function* solveTuple(Ls: readonly Entry[], bestR: number): Gen<TupleOk | { budget: true } | null> {
      const leave = Ls.flatMap((e) => e.L).sort((x, y) => x - y)
      for (const i of leave) leavingMark[i] = 1
      for (let i = 0; i < NA; i++) fin[i] = cur[i]
      const Sf = S0.slice()
      for (const i of leave) Sf[cur[i]] -= sz[i]
      const cnt = cons.map((c) => Array.from({ length: R }, () => new Int32Array(c.nf)))
      for (let i = 0; i < NA; i++) if (!leavingMark[i]) cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][cur[i]][f] += v })
      const ancIn: number[][] = Array.from({ length: R }, () => [])
      cons.forEach((c, ci) => { if (!leavingMark[c.anc]) ancIn[cur[c.anc]].push(ci) })
      const emptySeed = seedsR.filter((_, j) => Ls[j].empty)
      let best = null as Array<[number, number]> | null
      let bestRank = bestR
      const rest = new Float64Array(leave.length + 1)
      for (let k = leave.length - 1; k >= 0; k--) rest[k] = rest[k + 1] + leave[k] * R
      // Every anchor in h (i included, if i is one) still leads after i arrives (Sf[h] already counts i).
      const ok = (h: number, i: number): boolean => {
        for (const ci of ancIn[h]) {
          const c = cons[ci]
          if (c.S) { const a = cnt[ci][h].slice(); for (const [f, v] of c.fl[i]) a[f] += v; if (shortOf(c, Sf[h], a) > c.S) return false; continue }
          if (3 * c.t < Sf[h]) return false
          for (const [f, v] of c.fl[i]) if (cnt[ci][h][f] + v >= c.t) return false
        }
        const ci0 = consIdx.get(i)
        if (ci0 !== undefined) {
          const c = cons[ci0], a = cnt[ci0][h].slice()
          for (const [f, v] of c.fl[i]) a[f] += v
          if (c.S) { if (shortOf(c, Sf[h], a) > c.S) return false } else { if (3 * c.t < Sf[h]) return false; for (let f = 0; f < c.nf; f++) if (a[f] >= c.t) return false }
        }
        return true
      }
      function* dfs(k: number, rank: number): Gen<boolean> {
        if (nodeOver()) return false
        if (ticks >= nextYield) { pace(); yield }
        if (rank + rest[k] >= bestRank) return true
        if (k === leave.length) {
          for (let g = 0; g < R; g++) {
            if (!isSeed[g] && Sf[g] === S0[g]) continue
            const X: number[] = []
            for (let i = 0; i < NA; i++) if (fin[i] === g) X.push(i)
            if (!X.length || !pieceOk(X, g)) return true
          }
          bestRank = rank
          best = leave.map((i): [number, number] => [i, fin[i]])
          return true
        }
        const i = leave[k]
        // A destination must end up holding a neighbour of i, or be an emptied seed (i may be all it holds).
        const dom = new Set<number>()
        let wild = false
        for (const y of nbr[i]) { if (!leavingMark[y]) dom.add(cur[y]); else if (y < i) dom.add(fin[y]); else wild = true }
        for (const g of emptySeed) dom.add(g)
        const hs = wild ? [...Array(R).keys()] : [...dom].sort((x, y) => x - y)
        for (const h of hs) {
          if (h === cur[i] || rfix[h] || rdist[h] !== rdist[cur[i]] || Sf[h] + sz[i] > rcap[h]) continue
          if (rank + i * R + h + rest[k + 1] >= bestRank) break
          Sf[h] += sz[i]
          if (ok(h, i)) {
            fin[i] = h
            cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][h][f] += v })
            const ci0 = consIdx.get(i)
            if (ci0 !== undefined) ancIn[h].push(ci0)
            const go = yield* dfs(k + 1, rank + i * R + h)
            if (ci0 !== undefined) ancIn[h].pop()
            cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][h][f] -= v })
            fin[i] = cur[i]
            if (!go) { Sf[h] -= sz[i]; for (const x of leave) leavingMark[x] = 0; return false }
          }
          Sf[h] -= sz[i]
        }
        return true
      }
      const fine = yield* dfs(0, 0)
      for (const x of leave) leavingMark[x] = 0
      if (!fine) return { budget: true }
      return best ? { rank: bestRank, moves: best, f: Ls.reduce((s, e) => s + e.f, 0), n: Ls.reduce((s, e) => s + e.n, 0) } : null
    }

    // Partial check (necessary): the leave sets chosen so far (ch[j] = entry or null) can be placed when each unchosen seed keeps
    // only the atoms that stay in every one of its listed leave sets (its real remainder holds at least those, and arrivals only
    // add). Cap and rule R are exact; connectivity is relaxed to "a neighbour that could end in the destination".
    function* partialOk(ch: ReadonlyArray<Entry | null>, must: ReadonlyArray<ReadonlySet<number>>): Gen<boolean | 'budget'> {
      const Lset = new Set<number>(), own = new Map<number, number>()
      ch.forEach((e, j) => { if (e) for (const x of e.L) { Lset.add(x); own.set(x, seedsR[j]) } })
      const inBase = (i: number): boolean => { if (Lset.has(i)) return false; if (!isSeed[cur[i]]) return true; const j = seedsR.indexOf(cur[i]); return ch[j] ? true : must[j].has(i) }
      const Sf = new Array<number>(R).fill(0), cnt = cons.map((c) => Array.from({ length: R }, () => new Int32Array(c.nf)))
      const ancIn: number[][] = Array.from({ length: R }, () => [])
      for (let i = 0; i < NA; i++) if (inBase(i)) {
        Sf[cur[i]] += sz[i]
        cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][cur[i]][f] += v })
        const ci = consIdx.get(i)
        if (ci !== undefined) ancIn[cur[i]].push(ci)
      }
      const okH = (h: number, i: number): boolean => {
        for (const ci of ancIn[h]) {
          const c = cons[ci]
          if (c.S) { const a = cnt[ci][h].slice(); for (const [f, v] of c.fl[i]) a[f] += v; if (shortOf(c, Sf[h], a) > c.S) return false; continue }
          if (3 * c.t < Sf[h]) return false
          for (const [f, v] of c.fl[i]) if (cnt[ci][h][f] + v >= c.t) return false
        }
        const ci0 = consIdx.get(i)
        if (ci0 !== undefined) {
          const c = cons[ci0], a = cnt[ci0][h].slice()
          for (const [f, v] of c.fl[i]) a[f] += v
          if (c.S) { if (shortOf(c, Sf[h], a) > c.S) return false } else { if (3 * c.t < Sf[h]) return false; for (let f = 0; f < c.nf; f++) if (a[f] >= c.t) return false }
        }
        return true
      }
      const L = [...Lset].sort((x, y) => sz[y] - sz[x] || x - y)
      // Buildings i could join: one holding a neighbour that stays put, any building if a neighbour may also move, and a seed
      // whose base is empty (i could be all it holds).
      const doms = L.map((i) => {
        let wild = false
        const d = new Set<number>()
        for (const y of nbr[i]) { if (inBase(y)) d.add(cur[y]); else wild = true }
        for (let h = 0; h < R; h++) if (isSeed[h] && !Sf[h]) d.add(h)
        const oi = req(own.get(i))
        return (wild ? [...Array(R).keys()] : [...d]).filter((h) => h !== oi && !rfix[h] && rdist[h] === rdist[oi])
      })
      // Connectivity, necessary form: a final building holds at most its base, the atoms placed in it, and atoms of unchosen
      // seeds that may still move (pot); every member must link to the base (or to each other, if the base is empty) inside it.
      const dest = new Map<number, number>()
      const pot = new Uint8Array(NA)
      for (let x = 0; x < NA; x++) if (!Lset.has(x) && !inBase(x) && movable[x]) pot[x] = 1
      const connOk = (): boolean => {
        const touched = new Set(dest.values())
        ch.forEach((e, j) => { if (e) touched.add(seedsR[j]) })
        for (const g of touched) {
          const members: number[] = []
          for (let x = 0; x < NA; x++) if ((inBase(x) && cur[x] === g) || dest.get(x) === g) members.push(x)
          if (!members.length) continue
          const base = members.filter((x) => inBase(x)), start = base.length ? base : [members[0]]
          const inSup = (x: number): boolean => !!pot[x] || (inBase(x) && cur[x] === g) || dest.get(x) === g
          const seen = new Set(start), st = start.slice()
          while (st.length) { const x = req(st.pop()); for (const y of nbr[x]) if (!seen.has(y) && inSup(y)) { seen.add(y); st.push(y) } }
          for (const x of members) if (!seen.has(x)) return false
        }
        return true
      }
      function* dfs(k: number): Gen<boolean | 'budget'> {
        if (nodeOver()) return 'budget'
        if (ticks >= nextYield) { pace(); yield }
        if (k === L.length) return connOk()
        const i = L[k]
        for (const h of doms[k]) {
          if (Sf[h] + sz[i] > rcap[h]) continue
          Sf[h] += sz[i]
          if (okH(h, i)) {
            cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][h][f] += v })
            const ci0 = consIdx.get(i)
            if (ci0 !== undefined) ancIn[h].push(ci0)
            dest.set(i, h)
            const r = yield* dfs(k + 1)
            dest.delete(i)
            if (ci0 !== undefined) ancIn[h].pop()
            cons.forEach((c, ci) => { for (const [f, v] of c.fl[i]) cnt[ci][h][f] -= v })
            if (r) { Sf[h] -= sz[i]; return r }
          }
          Sf[h] -= sz[i]
        }
        return false
      }
      return yield* dfs(0)
    }

    // Step 2: depth-first over seeds (most constrained first), one leave set each, totals exactly F files; each partial choice
    // must pass partialOk, so a clash between two seeds prunes every completion at once. Among complete feasible choices the
    // fewest atoms, then the smallest rank, wins.
    function* merge(lists: ReadonlyArray<readonly Entry[]>, F: number, must: ReadonlyArray<ReadonlySet<number>>): Gen<TupleOk | null | 'budget'> {
      const order = seedsR.map((_, j) => j).sort((x, y) => lists[x].length - lists[y].length || x - y)
      const minRest = new Array<number>(order.length + 1).fill(0)
      for (let k = order.length - 1; k >= 0; k--) minRest[k] = minRest[k + 1] + lists[order[k]][0].f
      const ch: Array<Entry | null> = seedsR.map(() => null)
      let found = null as TupleOk | null
      function* rec(k: number, f: number): Gen<boolean> {
        if (k === order.length) {
          if (f !== F) return true
          const Ls = ch.slice() as Entry[]
          const n = Ls.reduce((s, e) => s + e.n, 0)
          if (found && n > found.n) return true
          const r = yield* solveTuple(Ls, found && n === found.n ? found.rank : Infinity)
          if (r && 'budget' in r) return false
          if (r && (!found || r.n < found.n || r.rank < found.rank)) found = r
          return true
        }
        const j = order[k]
        for (const e of lists[j]) {
          if (f + e.f + minRest[k + 1] > F) break
          ch[j] = e
          const ok = yield* partialOk(ch, must)
          if (ok === 'budget') return false
          if (ok) { if (!(yield* rec(k + 1, f + e.f))) return false }
          ch[j] = null
        }
        return true
      }
      if (!(yield* rec(0, 0))) return 'budget'
      return found
    }

    // Driver: the least files each seed must shed alone, then raise the total bound F until a level within it is feasible.
    // Every combination with at most F files is in the lists, so the first feasible level at or under F is the optimum.
    const shed = seedsR.map((s) => atomsIn[s].reduce((acc, x) => acc + (canGo[x] ? sz[x] : 0), 0))
    const minf: number[] = []
    for (let j = 0; j < seedsR.length; j++) {
      let B = Math.max(0, S0[seedsR[j]] - rcap[seedsR[j]]), step = 1
      for (;;) {
        const l = yield* enumSeed(seedsR[j], B)
        if (!l) return BUDGET
        if (l.length) { minf.push(l[0].f); break }
        if (B >= shed[j]) return null
        B = Math.min(shed[j], B + step); step *= 2
      }
    }
    const sumMin = minf.reduce((acc, x) => acc + x, 0), sumTot = shed.reduce((acc, x) => acc + x, 0)
    // Enumerate the lists for files up to Fhi, then try every exact total F from Flo to Fhi in turn; raise Fhi when none fits.
    let Flo = sumMin, Fhi = sumMin, step = 2
    for (;;) {
      const lists: Entry[][] = []
      for (let j = 0; j < seedsR.length; j++) { const l = yield* enumSeed(seedsR[j], Fhi - sumMin + minf[j]); if (!l) return BUDGET; lists.push(l) }
      let must: Array<Set<number>> = []
      for (let pass = 0; pass < 4; pass++) {
        must = seedsR.map((s, j) => { const out = new Set(atomsIn[s]); for (const e of lists[j]) for (const x of e.L) out.delete(x); return out })
        let changed = false
        for (let j = 0; j < seedsR.length; j++) {
          const kept: Entry[] = []
          for (const e of lists[j]) {
            const ch: Array<Entry | null> = seedsR.map(() => null)
            ch[j] = e
            const ok = yield* partialOk(ch, must)
            if (ok === 'budget') return BUDGET
            if (ok) kept.push(e)
          }
          if (kept.length !== lists[j].length) { changed = true; lists[j] = kept }
        }
        if (!changed) break
      }
      if (lists.every((l) => l.length)) {
        let found: TupleOk | null = null
        for (let F = Flo; F <= Fhi && !found; F++) { const r = yield* merge(lists, F, must); if (r === 'budget') return BUDGET; found = r }
        if (found) return { status: 'ok', movedFiles: found.f, movedAtoms: found.n, moves: found.moves.map(([i, g]): Move => [RA[i], roots[reg[g]]]) }
      }
      if (Fhi >= sumTot) return null
      Flo = Fhi + 1; Fhi = Math.min(sumTot, Fhi + step); step *= 2
    }
  }
}
