import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

/** Adds a Subresource Integrity hash to every script and stylesheet tag of the
 *  built page. The page and its files come from the same host, so this does not
 *  defend against that host; it makes a CDN or cache that serves a stale or
 *  altered asset against a newer index.html fail loudly instead of running. */
function subresourceIntegrity(): Plugin {
  return {
    name: 'termpolis-sri',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle
        if (bundle === undefined) return html
        return html.replace(
          /<(script|link)\b([^>]*?)\b(src|href)="\.?\/?([^"]+)"([^>]*)>/g,
          (tag, name: string, before: string, attr: string, file: string, after: string) => {
            const item = bundle[file]
            if (item === undefined || /\bintegrity=/.test(tag)) return tag
            const source = item.type === 'chunk' ? item.code : item.source
            const hash = createHash('sha384').update(source).digest('base64')
            return `<${name}${before}${attr}="./${file}"${after} integrity="sha384-${hash}">`
          },
        )
      },
    },
  }
}

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  // Relative URLs, so the built folder works wherever it is served from: the root of
  // https://remote.termpolis.com (the real deployment), a local test server, or a
  // preview. The page itself refuses to run anywhere but its own origin.
  base: './',
  plugins: [subresourceIntegrity()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    // One script, one stylesheet, nothing inlined: the CSP has no 'unsafe-inline'
    // and no data: for anything but images.
    assetsInlineLimit: 0,
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    reportCompressedSize: false,
  },
})
