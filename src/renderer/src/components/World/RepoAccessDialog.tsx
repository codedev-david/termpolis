// Lumopolis: paste a token to open a private repository. The token lives only in this dialog's field:
// it is trimmed and checked here, handed to `onSubmit` once, and the field is emptied on submit, on
// cancel and when the dialog goes away. Nothing outside the dialog keeps it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { normalizeToken } from '../../../../shared/world/repoAccess'
import { btnCls, dialogCls, fieldCls, primaryCls } from './worldTargets'
import { useUiZoom } from './worldPane'
import { holdFocus } from '../../hooks/useFocusTrap'
import { usePaneDialog } from './usePaneDialog'

export const TOKEN_PAGE_URL = 'https://github.com/settings/personal-access-tokens/new'

/** Azure DevOps: dev.azure.com, and the older <organisation>.visualstudio.com addresses. */
export function isAzureDevOps(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'dev.azure.com' || h.endsWith('.visualstudio.com')
}

/** Where to make a token on a host other than GitHub, in plain words. Only GitHub has a page Lumopolis can open for
 *  you, so the others say where to look. Azure DevOps takes any username beside a personal access token, and Lumopolis
 *  supplies one itself, so there is nothing to type but the token. */
export function tokenAdvice(host: string): string {
  if (isAzureDevOps(host)) {
    return (
      'On Azure DevOps, open your profile menu at the top right, choose Personal access tokens, then New Token. ' +
      'Give it Read access to Code, copy the token it shows once, and paste it here. You don\'t need a username: Azure DevOps ignores it, and Lumopolis fills one in.'
    )
  }
  return `Make the token in your account settings on ${host}, with permission to read this repository, then paste it here. You don't need a username: Lumopolis fills one in.`
}

export interface RepoAccessDialogProps {
  host: string
  busy: boolean
  /** What the last try came back with (a refused token, say); the dialog stays open for another paste. */
  error: string | null
  onSubmit(value: string): void
  onCancel(): void
}

export function RepoAccessDialog({ host, busy, error, onSubmit, onCancel }: RepoAccessDialogProps): JSX.Element {
  const zoom = useUiZoom()
  const [value, setValue] = useState('')
  const [refused, setRefused] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  // Use this token greys while the token is tried: the dialog keeps the focus, so Tab and Esc still work in it.
  useLayoutEffect(() => {
    if (busy) holdFocus(dialog.current as HTMLDivElement)
  }, [busy])

  // The field is emptied when the dialog goes away, whatever closed it.
  useEffect(() => {
    const el = field.current as HTMLInputElement
    return () => { el.value = '' }
  }, [])

  const submit = (): void => {
    if (busy) return
    const checked = normalizeToken(value)
    if (!checked.ok) { setRefused(checked.error); return }
    setRefused(null)
    setValue('')
    onSubmit(checked.value)
  }

  const cancel = (): void => {
    setValue('')
    onCancel()
  }

  // Tab and Shift+Tab go round this dialog's own controls wherever it is opened, the clone dialog or the world view's
  // notice (WP-SRC N2). The opener gives the focus back on close (CloneDialog, SignInNeededNotice): no move here.
  usePaneDialog(dialog, false)

  const shown = refused ?? error
  return (
    <div ref={dialog} tabIndex={-1} role="dialog" aria-label="Use a token" data-testid="world-repo-access" className={`${dialogCls} focus:outline-none`} style={zoom}>
      <h2 className="text-base font-semibold text-white">Use a token</h2>
      <p className="text-xs text-[#9ca3af]">
        A token is a key you make on {host === 'github.com' ? 'GitHub' : host} that lets Lumopolis read this one repository. Lumopolis uses it once and doesn't keep it.
      </p>
      {host === 'github.com' ? (
        <button type="button" className={`${btnCls} self-start`} onClick={() => { void window.termpolis.openExternal(TOKEN_PAGE_URL) }}>
          Make a token on GitHub
        </button>
      ) : (
        <p className="text-xs text-[#9ca3af]" data-testid="world-repo-access-advice">{tokenAdvice(host)}</p>
      )}
      <label className="flex flex-col gap-1 text-xs text-[#9ca3af]">
        Token
        <input
          ref={field}
          data-autofocus=""
          type="password"
          autoComplete="off"
          spellCheck={false}
          data-testid="world-repo-access-input"
          value={value}
          onChange={(e) => { setValue(e.target.value); setRefused(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit() }}
          className={fieldCls}
        />
      </label>
      {shown !== null && <p role="alert" className="text-xs text-[#f48771]">{shown}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={btnCls} onClick={cancel}>Cancel</button>
        <button type="button" className={primaryCls} disabled={busy} onClick={submit}>Use this token</button>
      </div>
    </div>
  )
}
