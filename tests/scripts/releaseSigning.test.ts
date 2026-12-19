import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as nodePath from 'node:path'

// v1.49.1 shipped an unsigned Termpolis.exe. Both eSigner steps failed (the JDK
// bundled inside CodeSignTool couldn't validate login.ssl.com's certificate),
// both were continue-on-error, and the build packed and published the
// unsigned bytes anyway. Defender quarantined the exe on install as
// Trojan:Win32/Cinjo.O!cl. These pin both halves of the fix.

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, string>; 'continue-on-error'?: unknown }

describe('release.yml never publishes an unsigned Windows build', () => {
  const yaml = require('js-yaml')
  const wf = yaml.load(
    fs.readFileSync(nodePath.join(process.cwd(), '.github/workflows/release.yml'), 'utf8'),
  ) as { jobs: Record<string, { steps?: Step[] }> }
  const steps = wf.jobs.build.steps ?? []

  const indexOf = (name: string) => {
    const i = steps.findIndex(s => s.name === name)
    expect(i, `step "${name}" exists`).toBeGreaterThanOrEqual(0)
    return i
  }
  const allSignSteps = steps
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => String(s.uses ?? '').startsWith('sslcom/esigner-codesign'))
  const signSteps = allSignSteps

  it('signs both the inner exe and the installer, and nothing else with a hand-kept eSigner step', () => {
    // The native binaries go through scripts/sign-windows-natives.ps1, which finds them. A per-file eSigner step
    // for one would be the hand-kept list again, and the next package to ship a binary would not be in it.
    expect(signSteps).toHaveLength(2)
    expect(signSteps.map(({ s }) => s.name)).toEqual(['Sign inner Termpolis.exe (Windows)', 'Sign Windows installer'])
  })

  const natives = 'Sign every native binary under resources (Windows)'
  const verifyNatives = 'Verify every native binary is signed (Windows)'

  it('signs every native binary by walking the tree, in a step that runs the discovery script (S-sign)', () => {
    const i = indexOf(natives)
    const step = steps[i] as Step & { env?: Record<string, string>; if?: string }
    const run = String(step.run)
    expect(run).toContain('scripts/sign-windows-natives.ps1')
    expect(run).toContain('-Root dist-electron-builder/win-unpacked/resources')
    expect(step.if).toBe("matrix.platform == 'win'")
    // The script signs with the CodeSignTool the inner-exe step installed, from these four.
    for (const v of ['SSL_COM_USERNAME', 'SSL_COM_PASSWORD', 'SSL_COM_CREDENTIAL_ID', 'SSL_COM_TOTP_SECRET']) {
      expect(step.env?.[v]).toBe(`\${{ secrets.${v} }}`)
    }
    // continue-on-error so the verify below names every failure; the verify is the gate.
    expect(step['continue-on-error']).toBe(true)
    expect(fs.existsSync(nodePath.join(process.cwd(), 'scripts', 'sign-windows-natives.ps1'))).toBe(true)
  })

  it('gives EVERY eSigner step a JVM heap larger than the installer: the action writes -Xmx only when it first installs CodeSignTool (rc.7 and rc.8 died with "Java heap space")', () => {
    expect(signSteps.length).toBeGreaterThan(0)
    for (const { s } of signSteps) {
      const mb = Number(String(s.with?.jvm_max_memory ?? '1024M').replace(/M$/, ''))
      expect(mb, `step "${s.name}"`).toBeGreaterThanOrEqual(3072)
    }
  })

  it('signs the natives after the inner exe (which installs CodeSignTool) and after the other-platform prebuilds are gone', () => {
    const i = indexOf(natives)
    expect(i).toBeGreaterThan(signSteps[0].i)
    expect(i).toBeGreaterThan(indexOf('Verify inner Termpolis.exe is signed (Windows)'))
    // Only win32-x64 is loaded by this x64 installer; the other prebuilds would ship unsigned.
    const drop = indexOf('Remove node-pty prebuilds for other platforms (Windows)')
    expect(drop).toBeLessThan(i)
    expect(String(steps[drop].run)).toContain("-ne 'win32-x64'")
  })

  it('checks every native binary on disk, after they are signed and before the installer is packed', () => {
    const verify = indexOf(verifyNatives)
    expect(verify).toBeGreaterThan(indexOf(natives))
    expect(verify).toBeLessThan(indexOf('Package — NSIS installer from signed dir (Windows)'))
    const run = String(steps[verify].run)
    // Walks the tree, not a list: any .node, .dll or .exe under resources.
    expect(run).toContain('win-unpacked/resources')
    expect(run).toContain("'.node', '.dll', '.exe'")
    expect(run).toContain('-EnforcePublisher')
    // Microsoft's own onnxruntime and conpty arrive signed and are not re-signed.
    expect(run).toContain('-AllowValidThirdParty')
    expect(steps[verify]['continue-on-error']).toBeUndefined()
  })

  it('requires the packages whose binaries were once missing from the signing, by file name', () => {
    const run = String(steps[indexOf(verifyNatives)].run)
    for (const n of [
      'pty.node', 'conpty.node', 'conpty_console_list.node', 'winpty.dll', 'winpty-agent.exe', // node-pty
      'launchsplash.node',
      'onnxruntime_binding.node', 'onnxruntime.dll', // onnxruntime-node
      'llama-addon.node', // node-llama-cpp
    ]) {
      expect(run).toContain(`'${n}'`)
    }
  })

  it('holds every signature check to the publisherName list the updater carries', () => {
    for (const { i } of signSteps) expect(String(steps[i + 1].run)).toContain('-EnforcePublisher')
  })

  it('gates the macOS embedding-model check (no continue-on-error)', () => {
    const i = indexOf('Verify embedding model bundled (macOS)')
    expect(steps[i]['continue-on-error']).toBeUndefined()
  })

  it('checks the signature on the very file each eSigner step signed, straight after it', () => {
    for (const { s, i } of signSteps) {
      const verify = String(steps[i + 1]?.run ?? '')
      expect(verify).toContain('scripts/verify-windows-signature.ps1')
      expect(verify).toContain(String(s.with?.file_path).replace('${{ github.workspace }}/', ''))
    }
  })

  it('checks the packed app (answer model, one native runtime) before the first signature is spent, not after the installer (rc.6)', () => {
    const early = indexOf('Verify the packed app before anything is signed (Windows)')
    expect(early).toBeGreaterThan(indexOf('Write app-update.yml into unpacked dir (Windows)'))
    expect(early).toBeLessThan(indexOf('Sign inner Termpolis.exe (Windows)'))
    const run = String(steps[early].run)
    for (const flag of ['--model', '--brain', '--native-runtime', '--launch-splash']) expect(run).toContain(flag)
  })

  it('puts the Intel llama prebuild into node_modules before the Mac pass packs both architectures', () => {
    const fetch = indexOf('Fetch the Intel llama prebuild (macOS)')
    expect(String(steps[fetch].run)).toContain('fetchLockedPackage.cjs @node-llama-cpp/mac-x64')
    expect(fetch).toBeLessThan(indexOf('Package (macOS + Linux)'))
  })

  it('lets the signature check fail the build, not continue-on-error swallow it', () => {
    for (const { i } of signSteps) {
      expect(steps[i + 1]['continue-on-error']).toBeUndefined()
    }
  })

  it('checks before anything is packed into the installer or uploaded', () => {
    expect(indexOf('Verify inner Termpolis.exe is signed (Windows)'))
      .toBeLessThan(indexOf('Package — NSIS installer from signed dir (Windows)'))
    expect(indexOf('Verify Windows installer is signed')).toBeLessThan(indexOf('Upload artifacts'))
  })

  it("hands eSigner's bundled JDK a current trust store before the first signing", () => {
    const i = indexOf("Give eSigner's bundled JDK a current trust store (Windows)")
    expect(i).toBeLessThan(signSteps[0].i)
    const run = String(steps[i].run)
    expect(run).toContain('JAVA_TOOL_OPTIONS=-Djavax.net.ssl.trustStore=$store ')
    expect(run).toContain('$env:GITHUB_ENV')
    // The root the 2019 JDK lacks; the step refuses a store without it.
    expect(run).toContain('SSL.com TLS RSA Root CA 2022')
  })
})

describe.skipIf(process.platform !== 'win32')('verify-windows-signature.ps1', () => {
  const script = nodePath.join(process.cwd(), 'scripts', 'verify-windows-signature.ps1')
  const verify = (file: string) =>
    spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', file, '-Label', 'Test binary'],
      { encoding: 'utf8' },
    )

  it('passes a binary with an embedded Authenticode signature', () => {
    // Official Node builds are signed the same way eSigner signs Termpolis.exe.
    const r = verify(process.execPath)
    expect(r.stdout, r.stderr).toContain('Test binary is signed by')
    expect(r.status).toBe(0)
  })

  it('fails a file that carries no signature', () => {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'verify-sig-'))
    const unsigned = nodePath.join(dir, 'Termpolis.exe')
    fs.writeFileSync(unsigned, Buffer.alloc(64, 1))
    try {
      const r = verify(unsigned)
      expect(r.stdout, r.stderr).toContain('::error::Test binary is NOT signed')
      expect(r.status).toBe(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('-EnforcePublisher', () => {
    const run = (file: string, publishers: string[] | null) => {
      const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'verify-pub-'))
      const pkg = nodePath.join(dir, 'package.json')
      const win = publishers ? { signtoolOptions: { publisherName: publishers } } : {}
      fs.writeFileSync(pkg, JSON.stringify({ build: { win } }))
      try {
        return spawnSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', file, '-Label', 'Test binary',
            '-EnforcePublisher', '-PackageJson', pkg],
          { encoding: 'utf8' },
        )
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
    // The CN node.exe is signed under, read the way the script reads it.
    const nodeCn = () =>
      spawnSync(
        'powershell.exe',
        ['-NoProfile', '-Command',
          `Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security'); (Get-AuthenticodeSignature -LiteralPath '${process.execPath}').SignerCertificate.Subject`],
        { encoding: 'utf8' },
      ).stdout.match(/CN=(?:"((?:[^"]|"")*)"|([^,\r\n]*))/)!

    it('passes a binary signed by a listed publisher', () => {
      const m = nodeCn()
      const r = run(process.execPath, ['Someone Else', (m[1] ?? m[2]).trim()])
      expect(r.stdout, r.stderr).toContain('is a listed publisher')
      expect(r.status).toBe(0)
    })

    it('fails a binary signed by anyone else', () => {
      const r = run(process.execPath, ['David Engelhart', 'Termpolis'])
      expect(r.stdout, r.stderr).toContain('is not one of the publisherName entries')
      expect(r.status).toBe(1)
    })

    it('fails a valid third-party signature unless -AllowValidThirdParty says the file is third-party', () => {
      const strict = run(process.execPath, ['David Engelhart', 'Termpolis'])
      expect(strict.status).toBe(1)
      const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'verify-3p-'))
      const pkg = nodePath.join(dir, 'package.json')
      fs.writeFileSync(pkg, JSON.stringify({ build: { win: { signtoolOptions: { publisherName: ['David Engelhart'] } } } }))
      try {
        const r = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', process.execPath, '-Label', 'Test binary',
            '-EnforcePublisher', '-AllowValidThirdParty', '-PackageJson', pkg],
          { encoding: 'utf8' },
        )
        expect(r.stdout, r.stderr).toContain('is not a Termpolis publisher, but its signature is Valid')
        expect(r.status).toBe(0)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('never lets -AllowValidThirdParty pass an unsigned file', () => {
      const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'verify-3p-unsigned-'))
      const pkg = nodePath.join(dir, 'package.json')
      const unsigned = nodePath.join(dir, 'x.dll')
      fs.writeFileSync(pkg, JSON.stringify({ build: { win: { signtoolOptions: { publisherName: ['David Engelhart'] } } } }))
      fs.writeFileSync(unsigned, Buffer.alloc(64, 1))
      try {
        const r = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', unsigned, '-Label', 'Test binary',
            '-EnforcePublisher', '-AllowValidThirdParty', '-PackageJson', pkg],
          { encoding: 'utf8' },
        )
        expect(r.stdout, r.stderr).toContain('::error::Test binary is NOT signed')
        expect(r.status).toBe(1)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('fails when package.json lists no publisher at all', () => {
      const r = run(process.execPath, null)
      expect(r.stdout, r.stderr).toContain('needs build.win.signtoolOptions.publisherName')
      expect(r.status).toBe(1)
    })
  })

  it('fails when the file is missing rather than passing vacuously', () => {
    const r = verify(nodePath.join(os.tmpdir(), 'verify-sig-missing', 'Termpolis.exe'))
    expect(r.stdout, r.stderr).toContain('::error::Test binary not found')
    expect(r.status).toBe(1)
  })
})

// scripts/sign-windows-natives.ps1 on a fixture tree: what it finds, what it leaves alone, what it stages and puts back.
// The real signer (CodeSignTool, a Windows runner and the eSigner account) is not here; -SignerScript stands in for it.
describe.skipIf(process.platform !== 'win32')('sign-windows-natives.ps1', () => {
  const script = nodePath.join(process.cwd(), 'scripts', 'sign-windows-natives.ps1')
  const tmp: string[] = []
  const mkdtemp = (p: string) => {
    const d = fs.mkdtempSync(nodePath.join(os.tmpdir(), p))
    tmp.push(d)
    return d
  }
  afterEach(() => {
    for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  type Plan = { rel: string; status: string; action: string; stage: string; result: string }

  // A resources tree like the packaged one: unpacked packages, a loose addon, a binary that arrived validly signed
  // (node.exe, Authenticode-signed like Microsoft's onnxruntime.dll), files that are not native, and one outside Root.
  const makeTree = () => {
    const base = mkdtemp('sign-natives-')
    const root = nodePath.join(base, 'resources')
    const put = (rel: string, data: Buffer) => {
      const f = nodePath.join(root, rel)
      fs.mkdirSync(nodePath.dirname(f), { recursive: true })
      fs.writeFileSync(f, data)
      return f
    }
    const files = {
      addon: put('app.asar.unpacked/node_modules/pkg/bins/win-x64/llama-addon.node', Buffer.alloc(64, 1)),
      dll: put('app.asar.unpacked/node_modules/pkg/bins/win-x64/ggml-base.dll', Buffer.alloc(64, 2)),
      exe: put('app.asar.unpacked/node_modules/pkg/tools/agent.exe', Buffer.alloc(64, 3)),
      loose: put('launch-splash/launchsplash.node', Buffer.alloc(64, 4)),
      upper: put('app.asar.unpacked/node_modules/pkg/UPPER.DLL', Buffer.alloc(64, 5)),
    }
    const valid = nodePath.join(root, 'app.asar.unpacked/node_modules/ort/onnxruntime.dll')
    fs.mkdirSync(nodePath.dirname(valid), { recursive: true })
    fs.copyFileSync(process.execPath, valid)
    put('app.asar.unpacked/node_modules/pkg/readme.txt', Buffer.alloc(8, 6))
    put('app.asar.unpacked/node_modules/pkg/index.js', Buffer.alloc(8, 7))
    const outside = nodePath.join(base, 'outside.dll')
    fs.writeFileSync(outside, Buffer.alloc(64, 8))
    return { base, root, files, valid, outside, stage: nodePath.join(base, 'stage'), plan: nodePath.join(base, 'plan.json') }
  }

  const signer = (body: string) => {
    const f = nodePath.join(mkdtemp('signer-'), 'fake-signer.ps1')
    fs.writeFileSync(f, `param([string]$InputFile)\n${body}\n`)
    return f
  }
  const SIGNS = "[IO.File]::AppendAllText($InputFile, 'SIGNED')\nWrite-Output \"Code signed successfully: $InputFile\""

  const run = (args: string[], env: Record<string, string | undefined> = {}) =>
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, CODE_SIGN_TOOL_PATH: undefined, SSL_COM_USERNAME: undefined, ...env } as NodeJS.ProcessEnv,
    })
  const readPlan = (p: string) =>
    (JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as Plan[]).map(x => ({ ...x, rel: x.rel.replace(/\\/g, '/') }))
  const tail = (f: string) => fs.readFileSync(f).subarray(-6).toString('latin1')

  it('finds every .node, .dll and .exe under Root and nothing else, and signs and stages nothing with -ListOnly', () => {
    const t = makeTree()
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-ListOnly'])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    const plan = readPlan(t.plan)
    expect(plan.map(p => p.rel).sort()).toEqual([
      'app.asar.unpacked/node_modules/ort/onnxruntime.dll',
      'app.asar.unpacked/node_modules/pkg/UPPER.DLL',
      'app.asar.unpacked/node_modules/pkg/bins/win-x64/ggml-base.dll',
      'app.asar.unpacked/node_modules/pkg/bins/win-x64/llama-addon.node',
      'app.asar.unpacked/node_modules/pkg/tools/agent.exe',
      'launch-splash/launchsplash.node',
    ])
    expect(fs.existsSync(t.stage)).toBe(false)
    for (const f of Object.values(t.files)) expect(fs.statSync(f).size).toBe(64)
  })

  it('leaves a file that is already validly signed alone, so no eSigner signature is spent on it', () => {
    const t = makeTree()
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-ListOnly'])
    expect(r.stdout, r.stderr).toContain('skip  app.asar.unpacked\\node_modules\\ort\\onnxruntime.dll  (already signed:')
    const plan = readPlan(t.plan)
    expect(plan.find(p => p.rel.endsWith('ort/onnxruntime.dll'))).toMatchObject({ status: 'Valid', action: 'skip' })
    expect(plan.filter(p => p.action === 'sign')).toHaveLength(5)
    // A .node is staged as a .dll copy (eSigner refuses ".node"); a .dll or .exe keeps its name.
    expect(plan.find(p => p.rel.endsWith('llama-addon.node'))!.stage).toMatch(/^\d{3}-llama-addon\.node\.dll$/)
    expect(plan.find(p => p.rel.endsWith('agent.exe'))!.stage).toMatch(/^\d{3}-agent\.exe$/)
  })

  it('signs each staged copy and puts it back over the original, and touches nothing else', () => {
    const t = makeTree()
    const validSize = fs.statSync(t.valid).size
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-SignerScript', signer(SIGNS)])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    for (const f of Object.values(t.files)) {
      expect(tail(f), f).toBe('SIGNED')
      expect(fs.statSync(f).size).toBe(64 + 6)
    }
    expect(fs.statSync(t.valid).size).toBe(validSize)
    expect(fs.statSync(t.outside).size).toBe(64)
    expect(readPlan(t.plan).filter(p => p.result === 'signed')).toHaveLength(5)
    // The staged copies are what the signer saw: ".node" never reaches it.
    const staged = fs.readdirSync(t.stage)
    expect(staged).toHaveLength(5)
    expect(staged.some(n => n.endsWith('.node'))).toBe(false)
    expect(staged.some(n => /llama-addon\.node\.dll$/.test(n))).toBe(true)
  })

  it('signs what it can when one file fails, leaves the failed one as it was, and exits 1', () => {
    const t = makeTree()
    const body = "if ($InputFile -like '*agent.exe') { Write-Output 'Error: the credential was refused'; exit 1 }\n" + SIGNS
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-RetryDelaySeconds', '0', '-SignerScript', signer(body)])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.stdout).toContain('::error::Could not sign app.asar.unpacked\\node_modules\\pkg\\tools\\agent.exe')
    expect(r.stdout).toContain('::error::1 of 5 native files could not be signed.')
    expect(fs.statSync(t.files.exe).size).toBe(64)
    expect(tail(t.files.addon)).toBe('SIGNED')
    expect(tail(t.files.loose)).toBe('SIGNED')
    const plan = readPlan(t.plan)
    expect(plan.find(p => p.rel.endsWith('agent.exe'))!.result).toBe('failed')
    expect(plan.filter(p => p.result === 'signed')).toHaveLength(4)
  })

  it('tries a failed file once more before giving up', () => {
    const t = makeTree()
    const counter = nodePath.join(t.base, 'tries.txt')
    // Fails the first time it sees agent.exe and signs it the second.
    const body = `if ($InputFile -like '*agent.exe') { if (-not (Test-Path -LiteralPath '${counter}')) { Set-Content -LiteralPath '${counter}' 'x'; Write-Output 'timed out'; exit 1 } }\n` + SIGNS
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-RetryDelaySeconds', '0', '-SignerScript', signer(body)])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('Signing app.asar.unpacked\\node_modules\\pkg\\tools\\agent.exe failed, trying once more')
    expect(tail(t.files.exe)).toBe('SIGNED')
  })

  it('does not count a signer that exits cleanly without saying it signed', () => {
    const t = makeTree()
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-RetryDelaySeconds', '0', '-SignerScript', signer("Write-Output 'done'")])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    for (const f of Object.values(t.files)) expect(fs.statSync(f).size).toBe(64)
  })

  it('is a no-op the second time: a signed file is skipped, so a re-run spends nothing', () => {
    // Needs a file the platform reports Valid after signing, which only the real signer makes; the fixture's Valid
    // copy of node.exe stands in: a tree holding only validly signed files has nothing to sign and no signer is called.
    const t = makeTree()
    for (const f of Object.values(t.files)) fs.rmSync(f)
    const r = run(['-Root', t.root, '-StageDir', t.stage, '-PlanPath', t.plan, '-SignerScript', signer("throw 'the signer must not run'")])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('Nothing to sign.')
    expect(fs.existsSync(t.stage)).toBe(false)
  })

  it('fails when Root is missing or holds no native file, so a layout change cannot pass vacuously', () => {
    const t = makeTree()
    const missing = run(['-Root', nodePath.join(t.base, 'nope'), '-SignerScript', signer(SIGNS)])
    expect(missing.status).toBe(1)
    expect(missing.stdout).toContain('does not exist, so the packaging layout changed')
    const empty = mkdtemp('sign-empty-')
    fs.writeFileSync(nodePath.join(empty, 'a.txt'), 'x')
    const none = run(['-Root', empty, '-SignerScript', signer(SIGNS)])
    expect(none.status).toBe(1)
    expect(none.stdout).toContain('No .node, .dll or .exe file under')
  })

  describe('without the test signer (the real CodeSignTool)', () => {
    it('stops at once when CodeSignTool was never installed, before staging anything', () => {
      const t = makeTree()
      const r = run(['-Root', t.root, '-StageDir', t.stage])
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('CodeSignTool is not installed')
      expect(fs.existsSync(t.stage)).toBe(false)
    })

    it('stops when the installed CodeSignTool has no bundled JDK or jar', () => {
      const t = makeTree()
      const tool = mkdtemp('cst-')
      const r = run(['-Root', t.root, '-StageDir', t.stage, '-CodeSignToolDir', tool])
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('has no bundled JDK or jar')
    })

    it('stops when an eSigner login value is not set for the step', () => {
      const t = makeTree()
      const tool = mkdtemp('cst-')
      fs.mkdirSync(nodePath.join(tool, 'jdk-11.0.2', 'bin'), { recursive: true })
      fs.writeFileSync(nodePath.join(tool, 'jdk-11.0.2', 'bin', 'java.exe'), 'x')
      fs.mkdirSync(nodePath.join(tool, 'jar'))
      fs.writeFileSync(nodePath.join(tool, 'jar', 'code_sign_tool-1.3.0.jar'), 'x')
      const r = run(['-Root', t.root, '-StageDir', t.stage, '-CodeSignToolDir', tool])
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('SSL_COM_USERNAME is not set for this step')
      expect(fs.existsSync(t.stage)).toBe(false)
    })
  })
})
