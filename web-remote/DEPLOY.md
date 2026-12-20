# Deploying Termpolis Remote in a browser

1. Build: `npm run build:web-remote` (from the repo root). The site lands in `web-remote/dist/`.
2. Copy everything in `web-remote/dist/`, including the hidden `.htaccess`, into the
   `termpolis-web` repo under `remote/`, so it is served at `https://termpolis.com/remote/`.
   (The Deploy Website action uploads that folder on push to main.)
3. Check on the live site: the page title is "Termpolis Remote", the browser console shows no
   Content-Security-Policy complaint, and the response carries the headers from `.htaccess`.

The build is reproducible: building the same commit twice gives identical files, so a
deployed copy can be checked by rebuilding. Nothing here runs a server, sets a cookie or
calls any address other than `wss://relay.termpolis.com`.
