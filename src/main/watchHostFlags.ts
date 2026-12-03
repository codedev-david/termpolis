// The flag main passes the git watch host (watchHost.ts) to turn its e2e recorder on: only under NODE_ENV=test in an
// unpackaged build (index.ts). A file of its own so that main's transport (watchHostTransport.ts) can name it without
// importing the host module into main's bundle.
export const WATCH_RECORD_ARG = '--termpolis-watch-record'
