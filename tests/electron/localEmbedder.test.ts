import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  EMBED_DIM,
  embedText,
  embedBatch,
  bucketByTokens,
  setWorkerSpawner,
  runAsBackgroundEmbeds,
  BACKGROUND_WORKER_TIMEOUT_MS,
  WORKER_RETRY_MS,
  WORKER_MAX_TIMEOUTS,
  isEmbedderReady,
  _setBackendForTests,
  _setOrtForTests,
  _resetEmbedderForTests,
  resolveEmbedderAssets,
  runAsDeferrableEmbeds,
  deferBackgroundEmbeds,
  EmbedDeferred,
} from '../../src/main/localEmbedder'
import { noteTyping, resetTypingQuiet } from '../../src/main/typingQuiet'
import { hasBundledModel } from './_modelFixture'

beforeEach(() => {
  _resetEmbedderForTests()
})

const tmpDirs: string[] = []
afterEach(() => {
  _resetEmbedderForTests()
  vi.restoreAllMocks()
  for (const d of tmpDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

// Fake onnxruntime-web: returns an all-ones hidden state so mean-pool +
// L2-normalize over H dims is deterministic (each component = 1/sqrt(H)).
function makeFakeOrt(opts: { typeIds?: boolean; throwOnCreate?: boolean; noEnv?: boolean; hidden?: number } = {}): unknown {
  class FakeTensor {
    type: string
    data: unknown
    dims: number[]
    constructor(type: string, data: unknown, dims: number[]) {
      this.type = type
      this.data = data
      this.dims = dims
    }
  }
  return {
    ...(opts.noEnv ? {} : { env: { wasm: { numThreads: 0 } } }),
    Tensor: FakeTensor,
    InferenceSession: {
      create: async () => {
        if (opts.throwOnCreate) throw new Error('session boom')
        return {
          inputNames:
            opts.typeIds === false
              ? ['input_ids', 'attention_mask']
              : ['input_ids', 'attention_mask', 'token_type_ids'],
          outputNames: ['last_hidden_state'],
          run: async (feeds: Record<string, { dims: number[] }>) => {
            const [B, S] = feeds.input_ids.dims
            const H = opts.hidden ?? 384 // realistic bge-small dim; override to exercise the dim-contract guard
            return { last_hidden_state: { data: new Float32Array(B * S * H).fill(1), dims: [B, S, H] } }
          },
        }
      },
    },
  }
}

function writeModelFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-fixture-'))
  tmpDirs.push(dir)
  fs.writeFileSync(
    path.join(dir, 'tokenizer.json'),
    JSON.stringify({
      model: {
        vocab: { '[PAD]': 0, '[UNK]': 1, '[CLS]': 2, '[SEP]': 3, hello: 4, world: 5 },
        max_input_chars_per_word: 100,
        continuing_subword_prefix: '##',
      },
      normalizer: { lowercase: true, strip_accents: null, handle_chinese_chars: true },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'tokenizer_config.json'),
    JSON.stringify({
      do_lower_case: true,
      unk_token: '[UNK]',
      cls_token: '[CLS]',
      sep_token: '[SEP]',
      pad_token: '[PAD]',
      model_max_length: 512,
    }),
  )
  fs.mkdirSync(path.join(dir, 'onnx'))
  fs.writeFileSync(path.join(dir, 'onnx', 'model_quantized.onnx'), 'dummy')
  return dir
}

describe('localEmbedder', () => {
  it('exposes the bge-small dimension (384)', () => {
    expect(EMBED_DIM).toBe(384)
  })

  it('returns a vector from the injected backend', async () => {
    _setBackendForTests(async (texts) => texts.map(() => new Array(384).fill(0.5)))
    const v = await embedText('hello world')
    expect(v).not.toBeNull()
    expect(v).toHaveLength(384)
    expect(v![0]).toBe(0.5)
  })

  it('applies the bge query instruction prefix only for queries', async () => {
    const seen: string[] = []
    _setBackendForTests(async (texts) => {
      seen.push(...texts)
      return texts.map(() => [1])
    })
    await embedText('find the auth bug', { isQuery: true })
    await embedText('a stored passage', { isQuery: false })
    expect(seen[0]).toContain('Represent this sentence for searching relevant passages:')
    expect(seen[0]).toContain('find the auth bug')
    // passages are embedded verbatim — no instruction prefix
    expect(seen[1]).toBe('a stored passage')
  })

  it('does not prefix by default (passage mode)', async () => {
    const seen: string[] = []
    _setBackendForTests(async (texts) => {
      seen.push(...texts)
      return texts.map(() => [1])
    })
    await embedText('plain text')
    expect(seen[0]).toBe('plain text')
  })

  it('returns null on empty / whitespace text without calling the backend', async () => {
    const backend = vi.fn(async (texts: string[]) => texts.map(() => [1]))
    _setBackendForTests(backend)
    expect(await embedText('')).toBeNull()
    expect(await embedText('   ')).toBeNull()
    expect(backend).not.toHaveBeenCalled()
  })

  it('embedBatch returns one vector per input, preserving order', async () => {
    _setBackendForTests(async (texts) => texts.map((t, i) => [i, t.length]))
    const out = await embedBatch(['a', 'bb', 'ccc'])
    expect(out).toHaveLength(3)
    expect(out[0]).toEqual([0, 1])
    expect(out[2]).toEqual([2, 3])
  })

  it('embedBatch applies the query prefix to every item when isQuery', async () => {
    const seen: string[] = []
    _setBackendForTests(async (texts) => {
      seen.push(...texts)
      return texts.map(() => [1])
    })
    await embedBatch(['one', 'two'], { isQuery: true })
    expect(seen.every((s) => s.startsWith('Represent this sentence for searching relevant passages:'))).toBe(true)
  })

  it('degrades to null when the backend throws (no crash)', async () => {
    _setBackendForTests(async () => {
      throw new Error('model failed to load')
    })
    expect(await embedText('x')).toBeNull()
  })

  it('degrades to null for items the backend did not return a vector for', async () => {
    // backend returns fewer rows than inputs
    _setBackendForTests(async () => [[1, 2, 3]])
    const out = await embedBatch(['a', 'b', 'c'])
    expect(out[0]).toEqual([1, 2, 3])
    expect(out[1]).toBeNull()
    expect(out[2]).toBeNull()
  })

  it('isEmbedderReady reflects a loaded backend', async () => {
    expect(isEmbedderReady()).toBe(false)
    _setBackendForTests(async (texts) => texts.map(() => new Array(384).fill(0)))
    await embedText('warm it up')
    expect(isEmbedderReady()).toBe(true)
  })

  it('reset clears the backend and ready state', async () => {
    _setBackendForTests(async (texts) => texts.map(() => [1]))
    await embedText('x')
    expect(isEmbedderReady()).toBe(true)
    _resetEmbedderForTests()
    expect(isEmbedderReady()).toBe(false)
  })
})

// ---- Real load path exercised with a FAKE onnxruntime-web (runs in CI; no
// model or native binary needed) — covers loadDefaultBackend + pooling. ----
describe('localEmbedder real load path (fake ort)', () => {
  it('loads tokenizer + model and embeds via mean-pool/normalize (with padding)', async () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt(), () => dir)
    const out = await embedBatch(['hello', 'hello world']) // different lengths → exercises padding skip
    expect(out).toHaveLength(2)
    expect(out[0]).toHaveLength(384)
    // all-ones hidden → mean-pooled + L2-normalized over H=384 → 1/sqrt(384) each
    expect(out[0]!.every((x) => Math.abs(x - 1 / Math.sqrt(384)) < 1e-6)).toBe(true)
    expect(isEmbedderReady()).toBe(true)
  })

  it('handles a model with no token_type_ids input', async () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt({ typeIds: false }), () => dir)
    expect(await embedText('hello world')).toHaveLength(384)
  })

  it('degrades to null when the asset dir is not found', async () => {
    _setOrtForTests(makeFakeOrt(), () => undefined)
    expect(await embedText('hello')).toBeNull()
  })

  it('degrades to null when the model file is missing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-nomodel-'))
    tmpDirs.push(dir)
    _setOrtForTests(makeFakeOrt(), () => dir)
    expect(await embedText('hello')).toBeNull()
  })

  it('degrades to null when ORT session creation throws', async () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt({ throwOnCreate: true }), () => dir)
    expect(await embedText('hello')).toBeNull()
  })

  it('tolerates an ort module without env.wasm', async () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt({ noEnv: true }), () => dir)
    expect(await embedText('hello world')).toHaveLength(384)
  })

  it('resolves the bundled model via process.resourcesPath (packaged path)', async () => {
    // Covers the real resolveAssetDir() production branch + first onnx candidate.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-res-'))
    tmpDirs.push(root)
    const modelDir = path.join(root, 'models', 'bge-small-en-v1.5')
    fs.mkdirSync(modelDir, { recursive: true })
    fs.writeFileSync(
      path.join(modelDir, 'tokenizer.json'),
      JSON.stringify({
        model: { vocab: { '[PAD]': 0, '[UNK]': 1, '[CLS]': 2, '[SEP]': 3, hello: 4 }, max_input_chars_per_word: 100, continuing_subword_prefix: '##' },
        normalizer: { lowercase: true, strip_accents: null, handle_chinese_chars: true },
      }),
    )
    fs.writeFileSync(path.join(modelDir, 'tokenizer_config.json'), JSON.stringify({ do_lower_case: true, model_max_length: 512 }))
    fs.writeFileSync(path.join(modelDir, 'model_quantized.onnx'), 'dummy') // first candidate (no onnx/ subdir)
    const proc = process as { resourcesPath?: string }
    const orig = proc.resourcesPath
    try {
      proc.resourcesPath = root
      _setOrtForTests(makeFakeOrt()) // no asset-dir override → real resolveAssetDir runs
      expect(await embedText('hello')).toHaveLength(384)
    } finally {
      proc.resourcesPath = orig
    }
  })

  it('resolveEmbedderAssets names the model folder and file the embedder loads, or undefined when one is missing', () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt(), () => dir)
    const found = resolveEmbedderAssets()
    expect(found?.dir).toBe(dir)
    expect(found && fs.existsSync(found.model) && path.basename(found.model)).toBe('model_quantized.onnx')
    _setOrtForTests(makeFakeOrt(), () => undefined)
    expect(resolveEmbedderAssets()).toBeUndefined()
    const noModel = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-nomodel-'))
    tmpDirs.push(noModel)
    _setOrtForTests(makeFakeOrt(), () => noModel)
    expect(resolveEmbedderAssets()).toBeUndefined()
  })

  it('rejects a model whose output dim != EMBED_DIM as a hard load failure (F29)', async () => {
    const dir = writeModelFixture()
    _setOrtForTests(makeFakeOrt({ hidden: 768 }), () => dir) // wrong bundled model (bge-base)
    expect(await embedText('hello world')).toBeNull()        // not accepted at a wrong dimension
    expect(isEmbedderReady()).toBe(false)                    // degrades to keyword-only, not a corrupt index
  })
})

// ---- Real native-free backend (onnxruntime-web WASM + BertTokenizer).
// Runs where the bge model is present (dev cache OR CI package-verify's
// downloaded resources/models); skipped in the plain unit jobs. ----
describe.skipIf(!hasBundledModel)('localEmbedder real native-free backend', () => {
  it('embeds with the real model: 384-dim + correct semantic ranking', async () => {
    _resetEmbedderForTests() // no injected backend → loads the real model
    const auth = await embedText('the authentication middleware validates jwt tokens')
    const pizza = await embedText('my favorite pizza topping is fresh basil')
    const query = await embedText('how does the app check auth tokens?', { isQuery: true })
    expect(auth).not.toBeNull()
    expect(auth).toHaveLength(384)
    expect(isEmbedderReady()).toBe(true)
    const dot = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0)
    // normalized vectors → dot product is cosine similarity
    expect(dot(query!, auth!)).toBeGreaterThan(dot(query!, pizza!))
  }, 60_000)
})

describe('bucketByTokens (BB12)', () => {
  it('bounds each bucket by total estimated tokens and covers every input once', () => {
    const texts = Array.from({ length: 5 }, () => 'x'.repeat(250)) // ~63 tokens each
    const buckets = bucketByTokens(texts, 128, 16)
    for (const b of buckets) {
      const tokens = b.reduce((s, i) => s + Math.ceil(texts[i].length / 4), 0)
      expect(b.length === 1 || tokens <= 128).toBe(true) // fits the budget or a lone oversized chunk
    }
    expect(buckets.flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4])
  })
  it('caps each bucket at maxCount regardless of the token budget', () => {
    const texts = Array.from({ length: 40 }, () => 'tiny')
    const buckets = bucketByTokens(texts, 10_000, 16)
    expect(Math.max(...buckets.map(b => b.length))).toBeLessThanOrEqual(16)
    expect(buckets.flat()).toHaveLength(40)
  })
  it('gives an oversized chunk its own bucket', () => {
    const buckets = bucketByTokens(['x'.repeat(10_000), 'small'], 1024, 16)
    expect(buckets.find(b => b.includes(0))).toEqual([0])
  })
  it('returns [] for empty input', () => {
    expect(bucketByTokens([], 1024, 16)).toEqual([])
  })

  it('embedBatch reassembles bucketed results in original input order', async () => {
    const vectors = new Map<string, number[]>([['a', [1, 0]], ['b', [0, 1]], ['c', [1, 1]]])
    _setBackendForTests(async (texts: string[]) => texts.map((t) => vectors.get(t) ?? [0, 0]))
    // Force tiny buckets via long-ish texts? Here they're short so all in one bucket;
    // the order-preservation contract must hold regardless of bucketing.
    const out = await embedBatch(['a', 'b', 'c'])
    expect(out).toEqual([[1, 0], [0, 1], [1, 1]])
  })
})

describe('worker-backed embedding orchestration (BB11)', () => {
  afterEach(() => setWorkerSpawner(null))

  it('uses the injected worker when a spawner is set and it succeeds', async () => {
    const workerEmbed = vi.fn(async (text: string) => [text.length, 0, 0])
    setWorkerSpawner(() => ({ embed: workerEmbed }))
    _setBackendForTests(async (texts: string[]) => texts.map(() => [999, 999, 999])) // in-process would differ
    const out = await embedBatch(['abc'])
    expect(out).toEqual([[3, 0, 0]]) // from the worker (len 3), not the in-process backend
    expect(workerEmbed).toHaveBeenCalledWith('abc')
  })

  it('falls back to the in-process backend when the worker RESOLVES null (crash/exit) (F9)', async () => {
    // embedWorker's failAll resolves pending with null on worker error/exit — a null result
    // is a MISS, so we must consult the working in-process backend, not report keyword-only.
    setWorkerSpawner(() => ({ embed: async () => null }))
    _setBackendForTests(async (texts: string[]) => texts.map(() => [7, 7, 7]))
    const out = await embedBatch(['abc'])
    expect(out).toEqual([[7, 7, 7]]) // came from the in-process backend, not the null worker
  })

  it('falls back to the in-process backend when the worker embed fails', async () => {
    setWorkerSpawner(() => ({ embed: async () => { throw new Error('worker boom') } }))
    _setBackendForTests(async (texts: string[]) => texts.map(() => [7, 7, 7]))
    expect(await embedBatch(['abc'])).toEqual([[7, 7, 7]])
  })

  it('with no spawner set, uses the in-process backend (byte-identical default)', async () => {
    _setBackendForTests(async (texts: string[]) => texts.map(() => [1, 2, 3]))
    expect(await embedBatch(['x'])).toEqual([[1, 2, 3]])
  })

  it('a backgroundOnly worker takes only the embeds run as background work, across their awaits; the rest stay in process (the memory host)', async () => {
    const worker = vi.fn(async () => [1, 1, 1])
    setWorkerSpawner(() => ({ embed: worker }), { backgroundOnly: true })
    _setBackendForTests(async (texts: string[]) => texts.map(() => [2, 2, 2]))
    expect(await embedBatch(['an Ask search'])).toEqual([[2, 2, 2]])
    expect(worker).not.toHaveBeenCalled()
    const bg = runAsBackgroundEmbeds(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 1))
      return await embedText('an ingest passage')
    })
    // An embed started outside while the background one is under way stays in process.
    expect(await embedBatch(['an agent search'])).toEqual([[2, 2, 2]])
    expect(await bg).toEqual([1, 1, 1])
    expect(worker).toHaveBeenCalledTimes(1)
    expect(worker).toHaveBeenCalledWith('an ingest passage')
  })

  it('a backgroundOnly worker that fails hands the background embed back to the in-process backend', async () => {
    setWorkerSpawner(() => ({ embed: async () => null }), { backgroundOnly: true })
    _setBackendForTests(async (texts: string[]) => texts.map(() => [7, 7, 7]))
    expect(await runAsBackgroundEmbeds(() => embedBatch(['abc']))).toEqual([[7, 7, 7]])
  })

  it('a background embed may take past the 10 s worker bound (a busy machine, 25 s measured) without the worker being dropped', async () => {
    vi.useFakeTimers()
    try {
      let n = 0
      const worker = vi.fn((text: string) => new Promise<number[]>((r) => setTimeout(() => r([text.length]), n++ === 0 ? 25_000 : 10)))
      setWorkerSpawner(() => ({ embed: worker }), { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      const slow = runAsBackgroundEmbeds(() => embedBatch(['abcd']))
      await vi.advanceTimersByTimeAsync(25_000)
      expect(await slow).toEqual([[4]]) // from the worker
      const next = runAsBackgroundEmbeds(() => embedBatch(['ab']))
      await vi.advanceTimersByTimeAsync(10)
      expect(await next).toEqual([[2]]) // the same worker, still in use
      expect(worker).toHaveBeenCalledTimes(2)
      expect(BACKGROUND_WORKER_TIMEOUT_MS).toBeGreaterThan(25_000)
    } finally { vi.useRealTimers() }
  })

  it('a background embed that never comes back still gives the worker up after BACKGROUND_WORKER_TIMEOUT_MS', async () => {
    vi.useFakeTimers()
    try {
      const dispose = vi.fn()
      setWorkerSpawner(() => ({ embed: () => new Promise<number[]>(() => {}), dispose }), { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [5]))
      const p = runAsBackgroundEmbeds(() => embedBatch(['x']))
      await vi.advanceTimersByTimeAsync(BACKGROUND_WORKER_TIMEOUT_MS)
      expect(await p).toEqual([[5]])
      expect(dispose).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('the give-up clock counts from when the worker starts an embed, not from when it was queued behind others (RESP review M-1)', async () => {
    vi.useFakeTimers()
    try {
      // The worker is one thread: it embeds one text at a time, each 25 s here (a busy machine).
      let busyUntil = 0
      const started: number[] = []
      const worker = vi.fn((text: string) => {
        const at = Math.max(Date.now(), busyUntil)
        busyUntil = at + 25_000
        return new Promise<number[]>((r) => setTimeout(() => { started.push(at); r([text.length]) }, busyUntil - Date.now()))
      })
      const dispose = vi.fn()
      setWorkerSpawner(() => ({ embed: worker, dispose }), { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      // Three passes at once (code ingest, the notes pass, session episodes): the third finishes 75 s after it was asked.
      const passes = ['a', 'bb', 'ccc'].map((t) => runAsBackgroundEmbeds(() => embedBatch([t])))
      await vi.advanceTimersByTimeAsync(75_000)
      expect(await Promise.all(passes)).toEqual([[[1]], [[2]], [[3]]]) // all from the worker
      expect(dispose).not.toHaveBeenCalled()
      expect(75_000).toBeGreaterThan(BACKGROUND_WORKER_TIMEOUT_MS)
    } finally { vi.useRealTimers() }
  })

  it('a timeout rests the worker, and the next embed after WORKER_RETRY_MS starts a new one: one timeout never retires it for the session', async () => {
    vi.useFakeTimers()
    try {
      let spawns = 0
      const embeds: number[] = []
      setWorkerSpawner(() => {
        const n = ++spawns
        return { embed: (t: string) => { embeds.push(n); return n === 1 ? new Promise<number[]>(() => {}) : Promise.resolve([t.length, n]) }, dispose: vi.fn() }
      }, { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      const hung = runAsBackgroundEmbeds(() => embedBatch(['x']))
      // A pass queued behind the hung embed: once that one times out it runs in process, never on the worker given up.
      const queued = runAsBackgroundEmbeds(() => embedBatch(['yy']))
      await vi.advanceTimersByTimeAsync(BACKGROUND_WORKER_TIMEOUT_MS)
      expect(await hung).toEqual([[0]])
      expect(await queued).toEqual([[0]])
      expect(embeds).toEqual([1])
      expect(await runAsBackgroundEmbeds(() => embedBatch(['zz']))).toEqual([[0]]) // resting: in process
      expect(spawns).toBe(1)
      await vi.advanceTimersByTimeAsync(WORKER_RETRY_MS)
      expect(await runAsBackgroundEmbeds(() => embedBatch(['abc']))).toEqual([[3, 2]]) // a new worker
      expect(spawns).toBe(2)
    } finally { vi.useRealTimers() }
  })

  it('WORKER_MAX_TIMEOUTS timeouts in a row retire the worker for the session, said once; an answer between them resets the count', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Every worker hangs, except that worker 2 answers its first embed once.
      let spawns = 0
      setWorkerSpawner(() => {
        const n = ++spawns
        let calls = 0
        return { embed: (t: string) => (n === 2 && calls++ === 0 ? Promise.resolve([t.length]) : new Promise<number[]>(() => {})) }
      }, { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      const once = async (): Promise<(number[] | null)[]> => {
        const p = runAsBackgroundEmbeds(() => embedBatch(['ab']))
        await vi.advanceTimersByTimeAsync(BACKGROUND_WORKER_TIMEOUT_MS)
        const out = await p
        await vi.advanceTimersByTimeAsync(WORKER_RETRY_MS)
        return out
      }
      expect(await once()).toEqual([[0]]) // worker 1 times out (1 in a row)
      expect(await once()).toEqual([[2]]) // worker 2 answers: the count starts again
      expect(await once()).toEqual([[0]]) // worker 2 times out (1)
      expect(await once()).toEqual([[0]]) // worker 3 (2)
      expect(warn).not.toHaveBeenCalled() // without the reset this would be the third, and the worker retired
      expect(await once()).toEqual([[0]]) // worker 4 (3): retired
      expect(WORKER_MAX_TIMEOUTS).toBe(3)
      expect(spawns).toBe(4)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('embedding worker given up')
      await vi.advanceTimersByTimeAsync(WORKER_RETRY_MS * 10)
      expect(await runAsBackgroundEmbeds(() => embedBatch(['ab']))).toEqual([[0]])
      expect(spawns).toBe(4) // retired: no new worker
      expect(warn).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('a plain worker busy with a background embed: an interactive one waits at most the 10 s bound for its turn, then runs in process, and the worker is kept', async () => {
    vi.useFakeTimers()
    try {
      const dispose = vi.fn()
      let n = 0
      const worker = vi.fn((text: string) => new Promise<number[]>((r) => setTimeout(() => r([text.length]), n++ === 0 ? 25_000 : 10)))
      setWorkerSpawner(() => ({ embed: worker, dispose }))
      _setBackendForTests(async (texts: string[]) => texts.map(() => [9]))
      const passage = runAsBackgroundEmbeds(() => embedBatch(['abcd']))
      await vi.advanceTimersByTimeAsync(0)
      const ask = embedBatch(['q'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await ask).toEqual([[9]]) // in process, after waiting its 10 s
      expect(worker).toHaveBeenCalledTimes(1) // never sent behind the passage
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await passage).toEqual([[4]]) // the passage finishes on the worker
      expect(dispose).not.toHaveBeenCalled() // waiting is not the worker's fault
      const next = embedBatch(['xy']) // and the worker takes the next embed at once
      await vi.advanceTimersByTimeAsync(10)
      expect(await next).toEqual([[2]])
    } finally { vi.useRealTimers() }
  })

  /** Whether `p` has settled by now (after the microtasks and any timers due at this instant). */
  async function settledNow(p: Promise<unknown>): Promise<boolean> {
    let done = false
    void p.then(() => { done = true }, () => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    return done
  }

  it('a worker that answers null (it crashed or exited) is a failure: given up at once, its next embed never sent to the dead thread, rested, and retired after WORKER_MAX_TIMEOUTS in a row (RESP fix-1 F-1)', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Like a real worker that died loading the model: failAll answers the embed in flight with null, and a message posted
      // to the exited thread afterwards is dropped, so a later embed would never be answered.
      let spawns = 0
      const sent: number[] = []
      const dispose = vi.fn()
      setWorkerSpawner(() => {
        const n = ++spawns
        let dead = false
        return {
          embed: () => { sent.push(n); if (dead) return new Promise<number[] | null>(() => {}); dead = true; return Promise.resolve(null) },
          dispose,
        }
      }, { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      for (let i = 0; i < WORKER_MAX_TIMEOUTS; i++) {
        const crash = runAsBackgroundEmbeds(() => embedBatch(['ab']))
        const behind = runAsBackgroundEmbeds(() => embedBatch(['cd'])) // queued behind the embed that crashed
        expect(await settledNow(crash)).toBe(true) // in process at once, not after a 60 s timeout
        expect(await settledNow(behind)).toBe(true)
        expect(await crash).toEqual([[0]])
        expect(await behind).toEqual([[0]])
        expect(await settledNow(runAsBackgroundEmbeds(() => embedBatch(['ef'])))).toBe(true) // resting: in process
        await vi.advanceTimersByTimeAsync(WORKER_RETRY_MS)
      }
      expect(sent).toEqual([1, 2, 3]) // one embed per worker: nothing sent to a thread that had died
      expect(dispose).toHaveBeenCalledTimes(WORKER_MAX_TIMEOUTS)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('embedding worker given up')
      await vi.advanceTimersByTimeAsync(WORKER_RETRY_MS * 10)
      expect(await runAsBackgroundEmbeds(() => embedBatch(['gh']))).toEqual([[0]])
      expect(spawns).toBe(WORKER_MAX_TIMEOUTS) // retired
    } finally { vi.useRealTimers() }
  })

  it('a blank text is not sent to the worker, and does not move its batch off it: its slot is null, as the worker and embedText give a blank (RESP fix-2 R2-2)', async () => {
    const embed = vi.fn(async (t: string) => [t.length])
    const dispose = vi.fn()
    const backend = vi.fn(async (texts: string[]) => texts.map(() => [0]))
    setWorkerSpawner(() => ({ embed, dispose }), { backgroundOnly: true })
    _setBackendForTests(backend)
    expect(await runAsBackgroundEmbeds(() => embedBatch(['abc', '  ', 'de']))).toEqual([[3], null, [2]])
    expect(await runAsBackgroundEmbeds(() => embedBatch([7 as unknown as string, 'f']))).toEqual([null, [1]]) // nor a value that is no text
    expect(embed.mock.calls.map((c) => c[0])).toEqual(['abc', 'de', 'f'])
    expect(backend).not.toHaveBeenCalled() // nothing ran on the calling thread
    expect(dispose).not.toHaveBeenCalled() // and a blank is no crash
  })

  it('an interactive text is not posted once its call is past its deadline: the last text answered at the deadline (RESP fix-2 R2-1)', async () => {
    vi.useFakeTimers()
    try {
      const worker = vi.fn((text: string) => new Promise<number[]>((r) => setTimeout(() => r([text.length]), 10_000)))
      setWorkerSpawner(() => ({ embed: worker }))
      _setBackendForTests(async (texts: string[]) => texts.map(() => [9]))
      const batch = embedBatch(['ab', 'cde'])
      await vi.advanceTimersByTimeAsync(10_000) // 'ab' answers at the deadline itself
      expect(await settledNow(batch)).toBe(true)
      expect(await batch).toEqual([[9], [9]]) // in process
      expect(worker).toHaveBeenCalledTimes(1) // 'cde' was never posted: nobody would read its answer
      const next = embedBatch(['wxyz'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await next).toEqual([[4]]) // and the worker was free for the next Ask at once
    } finally { vi.useRealTimers() }
  })

  it('an interactive text is not posted when its turn comes at its deadline: the embed ahead answered at that moment (RESP fix-2 R2-1)', async () => {
    vi.useFakeTimers()
    try {
      const worker = vi.fn((text: string) => new Promise<number[]>((r) => setTimeout(() => r([text.length]), 10_000)))
      setWorkerSpawner(() => ({ embed: worker }))
      _setBackendForTests(async (texts: string[]) => texts.map(() => [9]))
      const passage = runAsBackgroundEmbeds(() => embedBatch(['abcdef']))
      await vi.advanceTimersByTimeAsync(0)
      const ask = embedBatch(['q'])
      await vi.advanceTimersByTimeAsync(10_000) // the passage answers, and the Ask's turn comes, at its deadline
      expect(await settledNow(ask)).toBe(true)
      expect(await ask).toEqual([[9]])
      expect(await passage).toEqual([[6]])
      expect(worker).toHaveBeenCalledTimes(1) // the Ask's text was never posted
      const next = runAsBackgroundEmbeds(() => embedBatch(['xy']))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await next).toEqual([[2]]) // the turn was handed on
    } finally { vi.useRealTimers() }
  })

  it('an interactive embed on a plain worker gets 10 s in all, its wait for the worker and its run together (RESP fix-1 F-3)', async () => {
    vi.useFakeTimers()
    try {
      const dispose = vi.fn()
      const worker = vi.fn((text: string) => new Promise<number[]>((r) => setTimeout(() => r([text.length]), 6_000)))
      setWorkerSpawner(() => ({ embed: worker, dispose }))
      _setBackendForTests(async (texts: string[]) => texts.map(() => [9]))
      // 6 s waiting behind a passage, then 6 s of its own: 12 s, past the bound.
      const passage = runAsBackgroundEmbeds(() => embedBatch(['abcd']))
      await vi.advanceTimersByTimeAsync(0)
      const ask = embedBatch(['q'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await settledNow(ask)).toBe(true)
      expect(await ask).toEqual([[9]]) // in process at 10 s
      expect(await passage).toEqual([[4]])
      // Two texts of 6 s each: the second is cut off at 10 s from the start of the call, not 10 s from its own start.
      const batch = embedBatch(['ab', 'cde'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await settledNow(batch)).toBe(true)
      expect(await batch).toEqual([[9], [9]])
      await vi.advanceTimersByTimeAsync(4_000) // the worker finishes the text it was on (started at 18 s, done at 24 s)
      expect(dispose).not.toHaveBeenCalled() // a slow answer within its own bound is not the worker's fault
      const next = embedBatch(['xyz'])
      await vi.advanceTimersByTimeAsync(6_000)
      expect(await next).toEqual([[3]]) // the worker is kept, and free
    } finally { vi.useRealTimers() }
  })

  it('a new spawner starts with an empty turn queue: an embed left waiting on the old worker does not hold up the new one (RESP fix-1 F-4)', async () => {
    vi.useFakeTimers()
    try {
      const oldDispose = vi.fn()
      setWorkerSpawner(() => ({ embed: () => new Promise<number[]>(() => {}), dispose: oldDispose }), { backgroundOnly: true })
      _setBackendForTests(async (texts: string[]) => texts.map(() => [0]))
      const hung = runAsBackgroundEmbeds(() => embedBatch(['x']))
      await vi.advanceTimersByTimeAsync(0)
      setWorkerSpawner(() => ({ embed: async (t: string) => [t.length] }), { backgroundOnly: true })
      const fresh = runAsBackgroundEmbeds(() => embedBatch(['yy']))
      expect(await settledNow(fresh)).toBe(true)
      expect(await fresh).toEqual([[2]]) // from the new worker, at once
      await vi.advanceTimersByTimeAsync(BACKGROUND_WORKER_TIMEOUT_MS)
      expect(await hung).toEqual([[0]]) // the straggler times out and runs in process
      expect(oldDispose).toHaveBeenCalledTimes(1)
      expect(await runAsBackgroundEmbeds(() => embedBatch(['zzz']))).toEqual([[3]]) // and does not count against the new worker
    } finally { vi.useRealTimers() }
  })

  it('a plain worker (main, memory in process) still takes every embed, background or not, with the 10 s bound', async () => {
    vi.useFakeTimers()
    try {
      const worker = vi.fn(() => new Promise<number[]>(() => {}))
      setWorkerSpawner(() => ({ embed: worker }))
      _setBackendForTests(async (texts: string[]) => texts.map(() => [9]))
      const p = embedBatch(['q'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await p).toEqual([[9]]) // timed out at 10 s and fell back
      expect(worker).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('applies the query prefix before sending text to the worker', async () => {
    const seen: string[] = []
    setWorkerSpawner(() => ({ embed: async (t) => { seen.push(t); return [0] } }))
    await embedBatch(['hello'], { isQuery: true })
    expect(seen[0]).not.toBe('hello')
    expect(seen[0].endsWith('hello')).toBe(true) // QUERY_PREFIX was prepended
  })
})

describe('deferrable embeds (OF-25: a typing pulse stops a queued background embed)', () => {
  beforeEach(() => { resetTypingQuiet() })
  afterEach(() => { setWorkerSpawner(null); resetTypingQuiet() })

  /** Like embedWorker's real transport: an embed in flight is answered null once the thread is terminated (failAll on exit). */
  function killableWorkers(hold: (n: number) => boolean, answer: (n: number) => number[] = (n) => [n]) {
    const made: Array<{ n: number; sent: string[]; disposed: number }> = []
    const spawner = () => {
      const me = { n: made.length + 1, sent: [] as string[], disposed: 0 }
      made.push(me)
      const pending: Array<(v: number[] | null) => void> = []
      let dead = false
      return {
        embed: (text: string) => new Promise<number[] | null>((resolve) => {
          me.sent.push(text)
          if (dead) { resolve(null); return }
          if (hold(me.n)) pending.push(resolve)
          else resolve(answer(me.n))
        }),
        dispose: () => { me.disposed++; dead = true; for (const r of pending.splice(0)) setTimeout(() => r(null), 0) },
      }
    }
    return { made, spawner }
  }

  it('a pulse during a deferrable embed terminates the worker; the embed is deferred, never run in process, and not counted as a worker failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { made, spawner } = killableWorkers((n) => n <= WORKER_MAX_TIMEOUTS + 2)
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    // Killed WORKER_MAX_TIMEOUTS + 2 times in a row, with nobody typing since: every next embed starts a new worker at once
    // (no rest, no retirement).
    for (let i = 1; i <= WORKER_MAX_TIMEOUTS + 2; i++) {
      const p = runAsDeferrableEmbeds(500, () => embedBatch(['a queued passage']))
      await new Promise((r) => setTimeout(r, 0))
      expect(made.length).toBe(i)
      expect(made[i - 1].sent).toEqual(['a queued passage'])
      expect(deferBackgroundEmbeds()).toBe(true)
      await expect(p).rejects.toBeInstanceOf(EmbedDeferred)
      expect(made[i - 1].disposed).toBe(1)
    }
    expect(inProcess).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    // The next background embed goes to a NEW worker at once: the kills left the worker neither resting nor retired.
    const ok = runAsBackgroundEmbeds(() => embedBatch(['after']))
    await new Promise((r) => setTimeout(r, 0))
    expect(made.length).toBe(WORKER_MAX_TIMEOUTS + 3)
    expect(made[made.length - 1].sent).toEqual(['after'])
    expect(await ok).toEqual([[WORKER_MAX_TIMEOUTS + 3]])
  })

  it('a deferrable embed is not posted while the user typed within its quiet period; nothing runs in process', async () => {
    const worker = vi.fn(async () => [1])
    setWorkerSpawner(() => ({ embed: worker }), { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [2]))
    _setBackendForTests(inProcess)
    noteTyping(Date.now())
    await expect(runAsDeferrableEmbeds(500, () => embedBatch(['x']))).rejects.toBeInstanceOf(EmbedDeferred)
    expect(worker).not.toHaveBeenCalled()
    expect(inProcess).not.toHaveBeenCalled()
    // Quiet long enough: it runs on the worker.
    noteTyping(Date.now() - 600)
    expect(await runAsDeferrableEmbeds(500, () => embedBatch(['x']))).toEqual([[1]])
  })

  it('a pulse with no deferrable embed in flight, on a worker that has its model loaded, kills nothing', async () => {
    const dispose = vi.fn()
    let answer!: (v: number[]) => void
    let first = true
    setWorkerSpawner(() => ({
      embed: () => (first ? ((first = false), Promise.resolve([4])) : new Promise<number[]>((r) => { answer = r })),
      dispose,
    }), { backgroundOnly: true })
    expect(deferBackgroundEmbeds()).toBe(false) // nothing at all
    expect(await runAsBackgroundEmbeds(() => embedBatch(['warms the worker']))).toEqual([[4]])
    const bg = runAsBackgroundEmbeds(() => embedBatch(['an ingest passage']))
    await new Promise((r) => setTimeout(r, 0))
    expect(deferBackgroundEmbeds()).toBe(false) // a plain background embed is not stopped
    expect(dispose).not.toHaveBeenCalled()
    answer([5])
    expect(await bg).toEqual([[5]])
  })

  it('a plain background embed queued behind a killed one goes to the next worker, not to the calling thread', async () => {
    const { made, spawner } = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    const deferred = runAsDeferrableEmbeds(500, () => embedBatch(['queued']))
    const behind = runAsBackgroundEmbeds(() => embedBatch(['behind']))
    await new Promise((r) => setTimeout(r, 0))
    expect(deferBackgroundEmbeds()).toBe(true)
    await expect(deferred).rejects.toBeInstanceOf(EmbedDeferred)
    expect(await behind).toEqual([[20]])
    expect(made.length).toBe(2)
    expect(made[1].sent).toEqual(['behind'])
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('a background embed does not start the worker until nobody has typed for 500 ms: the start and its model load are background work', async () => {
    const { made, spawner } = killableWorkers(() => false)
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    noteTyping(Date.now() - 300)
    const t0 = Date.now()
    const bg = runAsBackgroundEmbeds(() => embedBatch(['an ingest passage']))
    await new Promise((r) => setTimeout(r, 50))
    expect(made.length).toBe(0) // typed 350 ms ago: no worker yet
    expect(await bg).toEqual([[1]])
    expect(made.length).toBe(1)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190) // started once 500 ms had passed since the key
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('a deferrable embed that would start the worker within 500 ms of typing is deferred, even when its own quiet period has passed', async () => {
    const { made, spawner } = killableWorkers(() => false)
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    noteTyping(Date.now() - 300)
    await expect(runAsDeferrableEmbeds(100, () => embedBatch(['queued']))).rejects.toBeInstanceOf(EmbedDeferred)
    expect(made.length).toBe(0)
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('after a typing kill no worker starts again until nobody has typed for 500 ms; the plain embed queued behind goes to it then', async () => {
    const { made, spawner } = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    const deferred = runAsDeferrableEmbeds(500, () => embedBatch(['queued']))
    const behind = runAsBackgroundEmbeds(() => embedBatch(['behind']))
    await new Promise((r) => setTimeout(r, 0))
    const killedAt = Date.now()
    noteTyping(killedAt) // as the memory host does on a typing pulse
    expect(deferBackgroundEmbeds()).toBe(true)
    await expect(deferred).rejects.toBeInstanceOf(EmbedDeferred)
    await new Promise((r) => setTimeout(r, 300))
    expect(made.length).toBe(1) // no respawn while the key is recent
    await expect(runAsDeferrableEmbeds(100, () => embedBatch(['another']))).rejects.toBeInstanceOf(EmbedDeferred)
    expect(made.length).toBe(1)
    expect(await behind).toEqual([[20]])
    expect(made.length).toBe(2)
    expect(made[1].sent).toEqual(['behind'])
    expect(Date.now() - killedAt).toBeGreaterThanOrEqual(490)
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('a pulse while a new worker loads its model for a plain background embed terminates it; the embed goes to a new worker once typing is quiet', async () => {
    const { made, spawner } = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(spawner, { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    const bg = runAsBackgroundEmbeds(() => embedBatch(['an ingest passage']))
    await new Promise((r) => setTimeout(r, 0))
    expect(made.length).toBe(1)
    noteTyping(Date.now() - 300)
    expect(deferBackgroundEmbeds()).toBe(true) // its first embed has not answered: the model is still loading
    expect(made[0].disposed).toBe(1)
    await new Promise((r) => setTimeout(r, 50))
    expect(made.length).toBe(1)
    expect(await bg).toEqual([[20]])
    expect(made.length).toBe(2)
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('an embed someone waits on (a memory search) is never held by the start gate or a typing kill, on either kind of worker', async () => {
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    // The memory host (backgroundOnly): a background embed is loading a new worker's model; someone types and searches.
    const host = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(host.spawner, { backgroundOnly: true })
    const bg = runAsBackgroundEmbeds(() => embedBatch(['an ingest passage']))
    await new Promise((r) => setTimeout(r, 0))
    noteTyping(Date.now())
    expect(deferBackgroundEmbeds()).toBe(true)
    let t = Date.now()
    expect(await embedBatch(['a memory search'], { isQuery: true })).toEqual([[99]]) // in process at once, gate or no gate
    expect(Date.now() - t).toBeLessThan(100)
    expect(host.made.length).toBe(1) // the search started no worker either
    expect(await bg).toEqual([[20]]) // the background embed waited for the quiet, as it should
    setWorkerSpawner(null)
    inProcess.mockClear()

    // A plain worker (every embed goes to it): typed just now, no worker yet. The search starts one at once.
    const plain = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(plain.spawner)
    noteTyping(Date.now())
    t = Date.now()
    const coldSearch = embedBatch(['a memory search'], { isQuery: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(plain.made.length).toBe(1)
    expect(deferBackgroundEmbeds()).toBe(false) // a pulse never stops it, even while the new worker loads its model
    expect(plain.made[0].disposed).toBe(0)
    setWorkerSpawner(null) // (the test's worker never answers: dropping it hands the search to this thread)
    expect(await coldSearch).toEqual([[99]])
    inProcess.mockClear()

    // A plain worker loading its model for a background embed, with a search queued behind it: the pulse kills the load, and
    // the search goes to a new worker straight away, not after the quiet.
    const behind = killableWorkers((n) => n === 1, (n) => [n * 10])
    setWorkerSpawner(behind.spawner)
    resetTypingQuiet()
    const load = runAsBackgroundEmbeds(() => embedBatch(['an ingest passage']))
    const search = embedBatch(['a memory search'], { isQuery: true })
    await new Promise((r) => setTimeout(r, 0))
    noteTyping(Date.now())
    t = Date.now()
    expect(deferBackgroundEmbeds()).toBe(true)
    expect(await search).toEqual([[20]])
    expect(Date.now() - t).toBeLessThan(100)
    expect(behind.made.length).toBe(2)
    expect(await load).toEqual([[20]])
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('a deferrable embed waiting its turn behind another is not posted if the user types meanwhile', async () => {
    const sent: string[] = []
    let answer!: (v: number[]) => void
    setWorkerSpawner(() => ({
      embed: (t: string) => { sent.push(t); return t === 'first' ? new Promise<number[]>((r) => { answer = r }) : Promise.resolve([7]) },
    }), { backgroundOnly: true })
    const first = runAsBackgroundEmbeds(() => embedBatch(['first']))
    const second = runAsDeferrableEmbeds(500, () => embedBatch(['second']))
    await new Promise((r) => setTimeout(r, 0))
    noteTyping(Date.now())
    answer([1])
    expect(await first).toEqual([[1]])
    await expect(second).rejects.toBeInstanceOf(EmbedDeferred)
    expect(sent).toEqual(['first'])
  })

  it('a plain background embed behind a killed one, with no next worker to start, embeds in process', async () => {
    const { made, spawner } = killableWorkers((n) => n === 1)
    setWorkerSpawner(() => (made.length === 0 ? spawner() : null), { backgroundOnly: true })
    _setBackendForTests(async (texts: string[]) => texts.map(() => [99]))
    const deferred = runAsDeferrableEmbeds(500, () => embedBatch(['queued']))
    const behind = runAsBackgroundEmbeds(() => embedBatch(['behind']))
    await new Promise((r) => setTimeout(r, 0))
    expect(deferBackgroundEmbeds()).toBe(true)
    await expect(deferred).rejects.toBeInstanceOf(EmbedDeferred)
    expect(await behind).toEqual([[99]])
  })

  it('a deferrable embed whose worker fails while the user types is deferred, not run in process', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    setWorkerSpawner(() => ({ embed: async () => { noteTyping(Date.now()); return null } }), { backgroundOnly: true })
    const inProcess = vi.fn(async (texts: string[]) => texts.map(() => [99]))
    _setBackendForTests(inProcess)
    await expect(runAsDeferrableEmbeds(500, () => embedBatch(['x']))).rejects.toBeInstanceOf(EmbedDeferred)
    expect(inProcess).not.toHaveBeenCalled()
  })

  it('with no worker at all, a deferrable embed runs in process when the user is quiet', async () => {
    _setBackendForTests(async (texts: string[]) => texts.map(() => [3]))
    expect(await runAsDeferrableEmbeds(500, () => embedBatch(['x']))).toEqual([[3]])
    noteTyping(Date.now())
    await expect(runAsDeferrableEmbeds(500, () => embedBatch(['x']))).rejects.toBeInstanceOf(EmbedDeferred)
  })
})
