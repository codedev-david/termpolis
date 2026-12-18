// Put one npm package, exactly as package-lock.json pins it, into node_modules.
//
// Why: the macOS release job runs on an Apple silicon runner and builds BOTH Mac architectures. npm skips an optional
// package whose "cpu" list excludes the host, and @node-llama-cpp/mac-x64 says cpu ["x64"], so the Intel app is packed with
// no llama prebuild at all (v2.0.0-rc.6: only mac-arm64-metal was there, which an Intel Mac cannot load). The release job
// calls `node scripts/fetchLockedPackage.cjs @node-llama-cpp/mac-x64` before packaging so the Intel pass has its prebuild;
// afterPack (scripts/nativePrebuilds.cjs) keeps it in the Intel app and out of the arm64 one.
//
// What is fetched is the lockfile's own `resolved` tarball, checked against the lockfile's `integrity` (sha512) before a
// byte is unpacked: a mismatch is fatal (exit 1). Anything else that goes wrong (the registry unreachable, no tar) only
// warns and exits 0, because an Intel app without the prebuild still works: it answers through the person's agent.

const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const path = require('path')
const { execFileSync } = require('child_process')

class IntegrityError extends Error {}

/** GET a URL into a Buffer, following up to 5 redirects. */
function download(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'user-agent': 'termpolis-release' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume()
          resolve(download(new URL(res.headers.location, url).toString(), redirects - 1))
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`GET ${url} answered ${res.statusCode}`))
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      })
      .on('error', reject)
  })
}

/** Unpack an npm tarball (its files sit under one top folder, "package/") into `dest`, with the system tar. */
function extractTarball(tarball, dest) {
  // Relative names and a cwd: a drive-letter path would read as a remote host to GNU tar.
  execFileSync('tar', ['-xzf', path.basename(tarball), '--strip-components=1', '-C', '.'], { cwd: dest, stdio: 'pipe' })
}

/**
 * Fetch `name` as the lockfile pins it into `<nodeModules>/<name>`; returns 'present' when it is already there, else 'fetched'.
 * `get` and `extract` are injectable for tests.
 */
async function fetchLockedPackage(name, { lockFile, nodeModules, get = download, extract = extractTarball }) {
  const dest = path.join(nodeModules, ...name.split('/'))
  if (fs.existsSync(path.join(dest, 'package.json'))) return 'present'

  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
  const entry = lock.packages && lock.packages[`node_modules/${name}`]
  if (!entry || !entry.resolved || !entry.integrity) {
    throw new Error(`${name} has no resolved URL and integrity in ${lockFile}`)
  }
  const dash = entry.integrity.indexOf('-')
  const algorithm = entry.integrity.slice(0, dash)
  const expected = entry.integrity.slice(dash + 1)
  if (!['sha512', 'sha384', 'sha256'].includes(algorithm)) throw new IntegrityError(`${name}: unsupported integrity ${algorithm}`)

  const bytes = await get(entry.resolved)
  const actual = crypto.createHash(algorithm).update(bytes).digest('base64')
  if (actual !== expected) {
    throw new IntegrityError(`${name}: the tarball from ${entry.resolved} does not match the lockfile's ${algorithm} (${actual} != ${expected})`)
  }

  fs.mkdirSync(dest, { recursive: true })
  const tarball = path.join(dest, 'package.tgz')
  try {
    fs.writeFileSync(tarball, bytes)
    extract(tarball, dest)
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw err
  }
  fs.rmSync(tarball, { force: true })
  if (!fs.existsSync(path.join(dest, 'package.json'))) {
    fs.rmSync(dest, { recursive: true, force: true })
    throw new Error(`${name}: the tarball held no package.json`)
  }
  return 'fetched'
}

async function main(argv, options = {}) {
  const names = argv.filter((a) => !a.startsWith('-'))
  if (names.length === 0) {
    console.error('Usage: node scripts/fetchLockedPackage.cjs <package-name>...')
    return 2
  }
  const root = options.root || path.resolve(__dirname, '..')
  for (const name of names) {
    try {
      const how = await fetchLockedPackage(name, {
        lockFile: path.join(root, 'package-lock.json'),
        nodeModules: path.join(root, 'node_modules'),
        ...options.hooks,
      })
      console.log(`[fetchLockedPackage] ${name}: ${how}`)
    } catch (err) {
      if (err instanceof IntegrityError) {
        console.error(`::error::[fetchLockedPackage] ${err.message}`)
        return 1
      }
      console.warn(`::warning::[fetchLockedPackage] ${name} was not fetched (${err.message}): the build goes on without it`)
    }
  }
  return 0
}

module.exports = { fetchLockedPackage, main, IntegrityError, extractTarball }

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}
