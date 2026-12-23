import { useEffect, useRef, useState } from 'react'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import type { ShellInfo, ShellType } from '../../types'
import { TERMINAL_THEMES, THEME_IDS, getTheme } from '../../themes/terminalThemes'
import { FONT_FAMILY_OPTIONS, getTerminalDefaults } from '../../lib/terminalDefaults'

const COLOR_SWATCHES = [
  '#22D3EE','#A5D6A7','#CE93D8','#EF9A9A','#FFE082',
  '#80CBC4','#FFCC80','#9FA8DA','#F48FB1','#C5E1A5','#80DEEA','#B0BEC5',
]

interface Props {
  shells: ShellInfo[]
  nextIndex: number
  defaultShell: ShellType
  /** Where the terminal should start; '' means the home directory. */
  defaultCwd?: string
  onCreate: (opts: { name: string; shellType: ShellType; color: string; fontSize: number; theme: string; fontFamily: string; cwd: string }) => void
  onCancel: () => void
}

export function AddTerminalModal({ shells, nextIndex, defaultShell, defaultCwd, onCreate, onCancel }: Props) {
  // Seed from the user's saved Terminal Defaults (Settings → General); anything
  // changed here overrides the defaults for this one terminal.
  const [defaults] = useState(() => getTerminalDefaults())
  const [name, setName] = useState(`Terminal ${nextIndex}`)
  const [shellType, setShellType] = useState<ShellType>(defaultShell)
  const [color, setColor] = useState(COLOR_SWATCHES[0])
  const [fontSize, setFontSize] = useState(defaults.fontSize)
  const [theme, setTheme] = useState(defaults.theme)
  const [fontFamily, setFontFamily] = useState(defaults.fontFamily)
  const [cwd, setCwd] = useState(defaultCwd ?? '')

  const selectedTheme = getTheme(theme)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  // Esc cancels, as in the app's other dialogs. On the window, so it works before anything in the dialog has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const handleFontSizeChange = (value: number) => {
    setFontSize(Math.min(32, Math.max(8, value)))
  }

  const handleBrowse = async () => {
    const pick = window.termpolis?.pickDirectory
    // Checked synchronously so the button is inert rather than throwing in a host
    // with no bridge (tests, the pre-preload first paint).
    if (typeof pick !== 'function') return
    try {
      const res = await pick(cwd || undefined)
      // A dismissed picker resolves with no path: keep whatever was already chosen.
      if (res?.success && res.data) setCwd(res.data)
    } catch {
      /* picker unavailable — leave the folder as it is */
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fadeIn">
      <div ref={dialogRef} className="bg-[#252526] rounded-lg p-6 w-96 shadow-xl flex flex-col gap-4">
        <h2 className="text-base font-semibold">New Terminal</h2>

        {/* Name */}
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden focus:border-[#0078d4]"
          />
        </label>

        {/* Folder. The one field that decides whether this terminal can ever show a git
            dot: the dot and the Changes rail both read the launch directory, and on
            Windows nothing can follow a `cd` afterwards. */}
        <label className="flex flex-col gap-1 text-sm">
          Folder
          <div className="flex items-center gap-2">
            <input
              value={cwd}
              onChange={e => setCwd(e.target.value)}
              placeholder="Home directory"
              spellCheck={false}
              className="flex-1 min-w-0 bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden focus:border-[#0078d4]"
            />
            <button
              onClick={handleBrowse}
              className="px-2 py-1 text-sm rounded border border-[#3c3c3c] hover:bg-[#3c3c3c] whitespace-nowrap"
            >Browse…</button>
          </div>
        </label>

        {/* Shell + Font Size side by side */}
        <div className="flex gap-3 items-end">
          <label className="flex flex-col gap-1 text-sm flex-1">
            Shell
            <select
              value={shellType}
              onChange={e => setShellType(e.target.value as ShellType)}
              className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden"
            >
              {shells.map(s => <option key={s.type} value={s.type}>{s.label}</option>)}
            </select>
          </label>
          <div className="flex flex-col gap-1 text-sm">
            Font Size
            <div className="flex items-center gap-1">
              <button
                onClick={() => handleFontSizeChange(fontSize - 1)}
                className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm hover:bg-[#3c3c3c] leading-none"
              >−</button>
              <input
                type="number"
                min={8}
                max={32}
                value={fontSize}
                onChange={e => handleFontSizeChange(Number(e.target.value))}
                className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden w-14 text-center"
              />
              <button
                onClick={() => handleFontSizeChange(fontSize + 1)}
                className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm hover:bg-[#3c3c3c] leading-none"
              >+</button>
            </div>
          </div>
        </div>

        {/* Theme pills */}
        <div className="flex flex-col gap-1 text-sm">
          Theme
          <div className="flex flex-wrap gap-2 mt-1">
            {THEME_IDS.map(id => {
              const t = getTheme(id)
              return (
                <button
                  key={id}
                  onClick={() => setTheme(id)}
                  style={{
                    background: t.background as string,
                    color: t.foreground as string,
                    border: `2px solid ${theme === id ? '#0078d4' : 'transparent'}`,
                    borderRadius: 4,
                    padding: '2px 8px',
                    fontSize: 12,
                  }}
                >
                  {TERMINAL_THEMES[id].name}
                </button>
              )
            })}
          </div>
        </div>

        {/* Font Family */}
        <label className="flex flex-col gap-1 text-sm">
          Font Family
          <select
            value={fontFamily}
            onChange={e => setFontFamily(e.target.value)}
            className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden"
          >
            {FONT_FAMILY_OPTIONS.map(f => (
              <option key={f.label} value={f.value}>{f.label}</option>
            ))}
          </select>
        </label>

        {/* Color swatches */}
        <div className="flex flex-col gap-1 text-sm">
          Color
          <div className="flex flex-wrap gap-2 mt-1">
            {COLOR_SWATCHES.map(c => (
              <button
                key={c}
                onClick={() => setColor(c)}
                style={{ background: c, width: 20, height: 20, borderRadius: 4, border: color === c ? '2px solid white' : '2px solid transparent' }}
                aria-label={c}
              />
            ))}
          </div>
        </div>

        {/* Theme Preview */}
        <div
          style={{
            background: selectedTheme.background as string,
            color: selectedTheme.foreground as string,
            fontFamily,
            fontSize,
            padding: '8px 12px',
            borderRadius: 4,
            height: 80,
            overflow: 'hidden',
            lineHeight: 1.5,
            border: '1px solid #3c3c3c',
          }}
        >
          <div>user@host:~/projects$ git status</div>
          <div>On branch main</div>
          <div>nothing to commit, working tree clean</div>
        </div>

        {/* Buttons */}
        <div className="flex gap-2 justify-end mt-2">
          <button onClick={onCancel} className="px-3 py-1 text-sm rounded hover:bg-[#3c3c3c]">Cancel</button>
          <button
            onClick={() => onCreate({
              name: name.trim() || `Terminal ${nextIndex}`,
              shellType,
              color,
              fontSize,
              theme,
              fontFamily,
              cwd: cwd.trim(),
            })}
            className="px-3 py-1 text-sm rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
          >Create</button>
        </div>
      </div>
    </div>
  )
}
