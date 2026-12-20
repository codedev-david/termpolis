# Deploying Termpolis Remote in a browser

The page is its own site at **https://remote.termpolis.com**, never a folder of
termpolis.com. Browser storage and scripts are shared per origin, and this page
holds pairing keys, so no other page's code may run beside it. The page checks this
itself: opened at any other address (or from a file), it shows "This is not the real
Termpolis Remote" and never asks for a code or a passphrase. The desktop's pairing
dialog shows the same address, from one shared constant (`src/shared/webRemote.ts`).

**What that check does not do.** It stops an unmodified copy of this page served from
another address. It does not stop a page somebody wrote themselves, which can look the
same, skip the check and speak the same bytes: the relay does not look at the page's
address, so it cannot tell the two apart. The protection against a lookalike page is
therefore not the page. It is (1) the address shown in the desktop's pairing dialog,
which the person is told to type or copy and nothing else, (2) the safety-word
confirmation on the desktop, without which a paired browser may do nothing, and (3)
capabilities that default to none, so a browser that does get paired holds no power
until the person grants it. A check of the `Origin` header at the relay is planned for
2.1 and is not part of 1.66.0.

Nothing here runs a server, sets a cookie or calls any address other than
`wss://relay.termpolis.com`. It is deployed only on purpose, never as a side effect of
a push: by hand as below, or by the manual `Deploy browser Remote` workflow
(`web-remote-deploy.yml`, dry run by default, dispatch with `dry_run=false` to publish).

## 1. Build

```bash
npm run build:web-remote      # from the repo root; the site lands in web-remote/dist/
```

CI builds it on every push too, and uploads the result as the `web-remote-dist`
artifact of the Tests run, so you can download that folder instead of building. The
build is reproducible: the same commit builds to identical files.

## 2. Deploy, no command line: the Cloudflare dashboard (primary)

1. Cloudflare dashboard, the account that holds termpolis.com and the relay:
   **Workers & Pages -> Create -> Pages -> Upload assets**.
2. Name the project `termpolis-remote`, then drag the **`dist` folder** onto the page
   (the folder, with `index.html`, `assets/` and `_headers` inside). Optionally
   delete `dist/.htaccess` first: it is only for Apache and would be served as a file.
3. **Deploy site**.
4. Open the project: **Custom domains -> Set up a custom domain** and enter
   `remote.termpolis.com`. termpolis.com is already on Cloudflare, so the DNS record
   and the certificate are created for you; it takes a minute or two.

**Does Pages honour `_headers` in an uploaded folder?** Yes: Cloudflare's Pages
documentation says a `_headers` file in the build output directory sets response
headers, and that holds for a direct upload as well as a Git build (it is only the
Functions that a drag-and-drop upload does not get). That is Cloudflare's documented
behaviour; it was not tested from here, which is why step "Check" below looks at the
real response. If the headers were NOT applied, the page keeps the `<meta>` tag with
the same policy (script, style, connect, image, worker, base and form rules all stay
enforced). What it would lose is `frame-ancestors 'none'` (a `<meta>` tag cannot carry
it, so the page could then be framed by another site), plus nosniff, no-referrer, the
permissions policy and the cross-origin policies. Treat missing headers as a failed
deploy and fix them before anyone pairs.

Pages also gives the project a `termpolis-remote.pages.dev` address. The page refuses
to run there (wrong origin), so it is inert; only `remote.termpolis.com` works.

## 2b. Deploy from a terminal (alternative): Workers static assets

`web-remote/wrangler.toml` describes the same site as an assets-only Worker
(`termpolis-remote`: no code, `workers_dev = false`, custom domain
`remote.termpolis.com`, assets from `dist`), mirroring `relay/wrangler.toml`. From
`web-remote/`, after building:

```bash
npx wrangler login        # once, in an interactive terminal; no token is stored in the repo
npx wrangler deploy
```

The custom domain is created by the deploy. Use one route or the other for the
hostname, not both: if the Pages project above already owns `remote.termpolis.com`,
remove it there before deploying the Worker.

## Check after deploying

1. Open `https://remote.termpolis.com`. The address bar must show exactly that
   address, and the page must show **Pair with your computer** (the pairing screen,
   or the unlock screen on a browser that has paired before) and not the "not the real
   Termpolis Remote" card: that card is the page's own origin check failing.
2. Browser developer tools -> Network -> the `remote.termpolis.com` document -> Response
   headers: `Content-Security-Policy` must be present and contain
   `frame-ancestors 'none'` (proof `_headers` was applied), and the Console must show
   no Content-Security-Policy message.
3. Page title is "Termpolis Remote".

## Apache fallback

`public/.htaccess` carries the same headers for a host that serves the built folder
from Apache. Use it only as the root of a dedicated subdomain (`remote.termpolis.com`
pointing at its own document root), never as a folder of another site.

## Keeping the policy in step

The policy exists in three places: the `<meta>` tag in `index.html`, `public/_headers`
and `public/.htaccess`. `tests/web-remote/build.test.ts` fails if they drift apart.
