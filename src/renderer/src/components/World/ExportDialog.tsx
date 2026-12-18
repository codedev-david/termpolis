// Lumopolis Export: save the world as one offline page. The dialog asks main what the world holds
// (world:export-info), lets the person choose smart Ask and, when the world has proposals, the whole world or
// one proposal, then runs one export under its own id (world:export). It follows that export's progress, and
// cancels it on Cancel or when it unmounts mid-run (Esc, or the pane closing). A saved file goes to onSaved;
// the pane shows ExportToast in its notice slot.
import { useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { WorldExportAiInfo, WorldExportInfo, WorldExportProgressEvent, WorldSavedFile } from '../../../../shared/world/types'
import { MAX_AI_PAGE_BYTES } from '../../../../shared/world/ask/pageAiBlocks'
import { AI_OPTION_HINT, AI_OPTION_LABEL, AI_TOO_BIG } from '../../../../shared/world/ask/pageAiCopy'
import { NO_MODEL } from '../../../../shared/world/exportMeta'
import { btnCls, dialogCls, fieldCls, primaryCls, UI_FAILED } from './worldTargets'
import { fileNameOf, formatMb, savedAtText } from './exportFormat'
import { useUiZoom } from './worldPane'
import { usePaneDialog } from './usePaneDialog'

type Step = WorldExportProgressEvent['step']

/** Cancels the export the ref names, if any; a cancel that fails changes nothing the person can act on. */
function stopRun(run: MutableRefObject<string | null>): void {
  const id = run.current
  if (id === null) return
  run.current = null
  window.termpolis.worldExportCancel(id).catch(() => undefined)
}

export interface ExportDialogProps {
  root?: string
  designKey?: string
  /**
   * A run is going, so the export uses the map as it was last saved: 'describing' while Lumopolis describes the parts
   * (the labelling stage), 'updating' in any other stage; null: none.
   */
  mapRun: 'describing' | 'updating' | null
  /** Describe parts with AI (Settings ▸ Lumopolis) is on; null: the setting isn't known yet. */
  describeOn: boolean | null
  /** A file was written. Called even after the dialog closed, when a cancel lost the race. */
  onSaved: (file: WorldSavedFile) => void
  onClose: () => void
}

/**
 * What the low-description note tells the person to do, so that most parts get described (spec 5.2); null: nothing
 * yet, since the step depends on a setting not known yet.
 */
function describeHint(design: boolean, describeOn: boolean | null, mapRun: ExportDialogProps['mapRun']): string | null {
  // A design's parts are described in the design conversation; a code world's by labelling, which a compile runs
  // when Describe parts with AI is on. Re-layout runs a full compile.
  if (design) return 'Ask Lumopolis to say what each part does'
  if (describeOn === false) return 'Turn on Describe parts with AI in Settings, then press Re-layout'
  if (mapRun !== null) return 'Wait for Lumopolis to finish updating the map'
  return describeOn === null ? null : 'Press Re-layout to have Lumopolis describe them'
}

export function ExportDialog({ root, designKey, mapRun, describeOn, onSaved, onClose }: ExportDialogProps): JSX.Element {
  const zoom = useUiZoom()
  const [info, setInfo] = useState<WorldExportInfo | null>(null)
  const [smart, setSmart] = useState(false)
  /** "Include on-page AI": off until the person turns it on. `aiInfo` is what main says it adds; null until it answers. */
  const [pageAi, setPageAi] = useState(false)
  const [aiInfo, setAiInfo] = useState<WorldExportAiInfo | null>(null)
  const [keywordOnly, setKeywordOnly] = useState<string | null>(null)
  const [scope, setScope] = useState<'whole' | 'proposal'>('whole')
  const [pick, setPick] = useState('')
  const [error, setError] = useState<string | null>(null)
  /** The export running now, with the smart choice it started with; null: none. */
  const [run, setRun] = useState<{ smart: boolean } | null>(null)
  const [prog, setProg] = useState<WorldExportProgressEvent | null>(null)
  const [indexTotal, setIndexTotal] = useState<number | null>(null)
  /** The id of the export running now: progress for any other id is ignored. */
  const box = useRef<HTMLDivElement>(null)
  usePaneDialog(box)
  const runRef = useRef<string | null>(null)
  /** How many runs ended while the dialog was open: each asks main for the info again. */
  const [ended, setEnded] = useState(0)
  const lastRun = useRef(mapRun)
  /** The latest info request: an older answer is ignored. */
  const infoSeq = useRef(0)
  /** The smart switch was set by the person, or by main refusing smart Ask: a new info keeps it. */
  const smartSet = useRef(false)

  // A run that ends changes what the world holds (descriptions, sizes), so the note and the numbers are asked again.
  useEffect(() => {
    if (lastRun.current !== null && mapRun === null) setEnded((n) => n + 1)
    lastRun.current = mapRun
  }, [mapRun])

  /** The world the dialog was last asked about, and the one whose info it shows (null: none yet). */
  const askedFor = useRef<string | null>(null)
  const shownFor = useRef<string | null>(null)

  useEffect(() => {
    const seq = ++infoSeq.current
    const world = JSON.stringify([root, designKey])
    if (askedFor.current !== null && askedFor.current !== world) {
      // Another world: nothing shown or chosen for the one before carries over, and it reads until the answer.
      shownFor.current = null
      smartSet.current = false
      setInfo(null)
      setError(null)
      setKeywordOnly(null)
    }
    askedFor.current = world
    const failed = (sentence: string): void => {
      // Asked again for the world it shows, a failure keeps what it shows: the export still works from the saved map.
      if (seq === infoSeq.current && shownFor.current !== world) setError(sentence)
    }
    // Asked once per world with the rest; an answer that never comes (or an older main) leaves the option out.
    Promise.resolve().then(() => window.termpolis.worldExportAiInfo()).then(
      (res) => { if (seq === infoSeq.current) setAiInfo(res.success ? res.data : null) },
      () => { if (seq === infoSeq.current) setAiInfo(null) },
    )
    window.termpolis.worldExportInfo({ root, designKey }).then(
      (res) => {
        if (seq !== infoSeq.current) return
        if (!res.success) { failed(res.error); return }
        const data = res.data
        shownFor.current = world
        setInfo(data)
        if (!smartSet.current) setSmart(data.smartDefault && data.smartAvailable)
        setPick((p) => (data.proposals.some((x) => x.id === p) ? p : data.proposals[0]?.id ?? ''))
      },
      () => failed(UI_FAILED),
    )
  }, [root, designKey, ended])

  useEffect(() => {
    const off = window.termpolis.onWorldExportProgress((e) => {
      if (e.exportId !== runRef.current) return
      setProg(e)
      if (e.step === 'index' && e.total > 0) setIndexTotal(e.total)
    })
    return () => {
      stopRun(runRef)
      off()
    }
  }, [])

  const cancel = (): void => {
    stopRun(runRef)
    setRun(null)
    onClose()
  }

  // Bound only to the Export button, which is disabled until the info is in and while a run goes.
  const start = (): void => {
    const id = crypto.randomUUID()
    const useSmart = smart
    const useAi = aiOn
    runRef.current = id
    setRun({ smart: useSmart })
    setProg(null)
    setIndexTotal(null)
    setError(null)
    const proposalId = scope === 'proposal' ? pick : undefined
    window.termpolis.worldExport({ exportId: id, root, designKey, smart: useSmart, proposalId, ...(useAi ? { pageAi: true } : {}) }).then(
      (res) => {
        const mine = runRef.current === id
        if (res.success && 'path' in res.data) {
          onSaved(res.data)
          if (mine) { runRef.current = null; onClose() }
          return
        }
        if (!mine) return
        runRef.current = null
        setRun(null)
        if (res.success) return // the save dialog was closed: back to the choices
        if (res.keywordOnly) { setKeywordOnly(res.error); smartSet.current = true; setSmart(false); return }
        setError(res.error)
      },
      () => {
        if (runRef.current !== id) return
        runRef.current = null
        setRun(null)
        setError(UI_FAILED)
      },
    )
  }

  const running = run !== null
  const keywordWhy = keywordOnly ?? (info !== null && !info.smartAvailable ? NO_MODEL : null)
  const hint = describeHint(designKey !== undefined, describeOn, mapRun)
  // The AI is offered when this copy has it, and not when it would make the page too big for a browser to open.
  const pageBase = info === null ? 0 : smart ? info.smartBytes : info.keywordBytes
  const aiCan = aiInfo !== null && aiInfo.available
  const aiTooBig = aiCan && pageBase + aiInfo.extraBytes > MAX_AI_PAGE_BYTES
  const aiOn = pageAi && aiCan && !aiTooBig
  const steps: Step[] = run !== null && run.smart ? ['prepare', 'index', 'write'] : ['prepare', 'write']
  const current = prog === null ? 0 : steps.indexOf(prog.step)
  const pct = prog !== null && prog.total > 0 ? Math.min(100, Math.round((prog.done / prog.total) * 100)) : 0
  const label = (s: Step): string => {
    if (s === 'prepare') return 'Preparing the map'
    if (s === 'write') return 'Writing the file'
    return indexTotal !== null ? `Indexing ${indexTotal} parts for smart Ask` : 'Indexing parts for smart Ask'
  }

  return (
    <div ref={box} tabIndex={-1} role="dialog" aria-label="Export Lumopolis world" data-testid="world-export-dialog" className={`${dialogCls} focus:outline-none`} style={zoom}>
      <h2 className="text-base font-semibold text-white">Export Lumopolis world</h2>
      {info === null && error === null && (
        <p data-testid="world-export-loading" className="text-xs text-[#9ca3af]">Reading the world…</p>
      )}
      {info !== null && (
        <>
          {info.proposals.length > 0 && (
            <div role="radiogroup" aria-labelledby="world-export-what" className="flex gap-3 text-xs">
              <span id="world-export-what" className="text-[#9ca3af] pt-0.5">What</span>
              <div className="flex flex-col gap-1.5 min-w-0">
                <label className="inline-flex items-center gap-1.5">
                  <input type="radio" name="world-export-scope" checked={scope === 'whole'} disabled={running} onChange={() => setScope('whole')} />
                  Whole world
                </label>
                <div className="flex items-center gap-1.5">
                  <label className="inline-flex items-center gap-1.5 shrink-0">
                    <input type="radio" name="world-export-scope" checked={scope === 'proposal'} disabled={running} onChange={() => setScope('proposal')} />
                    Proposal:
                  </label>
                  <select
                    aria-label="Proposal to export"
                    value={pick}
                    onChange={(e) => setPick(e.target.value)}
                    disabled={running || scope !== 'proposal'}
                    className={`${fieldCls} min-w-0`}
                  >
                    {info.proposals.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                </div>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label className="inline-flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={smart} disabled={running || keywordWhy !== null} onChange={(e) => { smartSet.current = true; setSmart(e.target.checked) }} />
              Include smart Ask (works offline, adds ~35 MB)
            </label>
            <p className="text-xs text-[#9ca3af] pl-5">Finds the parts that match a question by meaning.</p>
            {keywordWhy !== null && <p data-testid="world-export-keyword" className="text-xs text-[#f0b429] pl-5">{keywordWhy}</p>}
            {keywordWhy === null && !info.smartDefault && (
              <p data-testid="world-export-note" className="text-xs text-[#f0b429] pl-5">
                Most parts aren&apos;t described yet, so smart Ask would mostly match file names.{hint !== null && ` ${hint}, or export with keyword Ask.`}
              </p>
            )}
            {aiInfo !== null && (
              <div data-testid="world-export-ai" className="mt-1">
                {/* One label, no paragraph of its own: the dialog is small, and a taller one covers the whole 2D map behind it on a small window. */}
                <label className="flex items-start gap-1.5 text-xs" title={AI_OPTION_HINT}>
                  <input className="mt-0.5" type="checkbox" checked={aiOn} disabled={running || !aiCan || aiTooBig} onChange={(e) => setPageAi(e.target.checked)} />
                  <span>
                    {AI_OPTION_LABEL}.{' '}
                    <span data-testid="world-export-ai-line" className={aiCan && !aiTooBig ? 'text-[#9ca3af]' : 'text-[#f0b429]'}>{aiTooBig ? AI_TOO_BIG : aiInfo.line}</span>
                  </span>
                </label>
              </div>
            )}
          </div>
          <p className="text-xs text-[#9ca3af]">Includes cards, tours, layers and themes. Not included: your conversation, and file paths outside the project.</p>
          {mapRun !== null && (
            <p data-testid="world-export-saved-at" className="text-xs text-[#9ca3af]">
              Uses the map as it was saved at {savedAtText(info.savedAt)}; {mapRun === 'describing' ? 'Lumopolis is still describing its parts.' : 'Lumopolis is still updating it.'}
            </p>
          )}
        </>
      )}
      {running && (
        <div className="flex flex-col gap-2">
          <ol data-testid="world-export-steps" className="flex flex-col gap-1 text-xs">
            {steps.map((s, i) => {
              const state = i < current ? 'done' : i === current ? 'current' : 'pending'
              return (
                <li key={s} data-state={state} className={`inline-flex items-center gap-2 ${state === 'pending' ? 'text-[#9ca3af]' : 'text-[#d4d4d4]'}`}>
                  <i
                    aria-hidden="true"
                    className={`w-3 text-center ${state === 'done' ? 'fa-solid fa-check text-[#3fb950]' : state === 'current' ? 'fa-solid fa-spinner fa-spin text-[#0078d4]' : 'fa-regular fa-circle'}`}
                  />
                  {label(s)}
                </li>
              )
            })}
          </ol>
          <div className="flex items-center gap-2">
            <div
              role="progressbar"
              aria-label="Export progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="h-1.5 flex-1 rounded bg-[#3c3c3c] overflow-hidden"
            >
              <div className="h-full bg-[#0078d4] transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            {prog !== null && prog.step === 'index' && (
              <span data-testid="world-export-count" className="text-[11px] text-[#9ca3af] tabular-nums">{prog.done} of {prog.total}</span>
            )}
          </div>
        </div>
      )}
      {error !== null && <p role="alert" className="text-xs text-[#f48771]">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {info !== null && (
          <p data-testid="world-export-size" className="mr-auto text-xs text-[#d4d4d4]">About {formatMb(pageBase + (aiOn ? aiInfo.extraBytes : 0))} MB</p>
        )}
        <button type="button" className={btnCls} onClick={cancel}>Cancel</button>
        <button type="button" className={primaryCls} disabled={info === null || running} onClick={start}>{running ? 'Exporting…' : 'Export…'}</button>
      </div>
    </div>
  )
}

export interface ExportToastProps {
  file: WorldSavedFile
  onDismiss: () => void
}

/** The pane's notice after a save: the file's name and size, and buttons to show it in its folder or open it. */
export function ExportToast({ file, onDismiss }: ExportToastProps): JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const call = (fn: typeof window.termpolis.worldShowFile): void => {
    setError(null)
    fn(file.path).then(
      (res) => { if (!res.success) setError(res.error) },
      () => setError(UI_FAILED),
    )
  }
  const link = 'text-[#4fc1ff] hover:underline'
  return (
    <span data-testid="world-export-toast" className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span><i className="fa-solid fa-circle-check text-[#3fb950] mr-1.5" aria-hidden="true" />Exported {fileNameOf(file.path)} <span className="whitespace-nowrap">({formatMb(file.bytes)} MB)</span></span>
      <button type="button" className={link} onClick={() => call(window.termpolis.worldShowFile)}>Show in folder</button>
      <button type="button" className={link} onClick={() => call(window.termpolis.worldOpenFile)}>Open</button>
      <button type="button" aria-label="Dismiss" className="text-[#999] hover:text-white" onClick={onDismiss}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
      {error !== null && <span role="alert" className="basis-full text-[#f48771]">{error}</span>}
    </span>
  )
}
