import { useEffect, useState, type ComponentProps, type ComponentType } from 'react'

/**
 * A component whose code is loaded when it is first shown, in place of React's lazy() in a <Suspense>.
 *
 * React draws what a <Suspense> waited for at its lowest priority, the one with no time limit (its retry lanes): on a page
 * that keeps updating, as with terminals at work, every update starts it over, and it may never show. A <Suspense> also
 * hides everything else in it while one part loads. Here the loaded code is an ordinary update, drawn as soon as any other,
 * and what is beside it stays. `fallback` stands in until then; a load that fails is thrown to the error boundary around it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as React's own lazy() has it: any props at all
export function lazyPanel<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, fallback: JSX.Element | null = null): ComponentType<ComponentProps<T>> {
  let asked: Promise<void> | undefined
  let Loaded: ComponentType<ComponentProps<T>> | undefined
  return function LazyPanel(props: ComponentProps<T>): JSX.Element | null {
    const [, setLoaded] = useState(false)
    const [failed, setFailed] = useState<{ error: unknown } | null>(null)
    useEffect(() => {
      if (Loaded) { setLoaded(true); return } // it may have come since this was drawn
      let live = true
      asked ??= load().then((m) => { Loaded = m.default })
      asked.then(() => { if (live) setLoaded(true) }, (error: unknown) => { if (live) setFailed({ error }) })
      return () => { live = false }
    }, [])
    if (failed) throw failed.error
    return Loaded ? <Loaded {...props} /> : fallback
  }
}
