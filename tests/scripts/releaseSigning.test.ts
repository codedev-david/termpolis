import { describe, it, expect } from 'vitest'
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
  const isNative = (p: unknown) => /\.(node|dll)$|winpty-agent\.exe$/.test(String(p))
  const signSteps = allSignSteps.filter(({ s }) => !isNative(s.with?.file_path))
  const nativeSteps = allSignSteps.filter(({ s }) => isNative(s.with?.file_path))

  it('signs both the inner exe and the installer', () => {
    expect(signSteps).toHaveLength(2)
  })

  it('signs every native binary node-pty and the launch splash ship (S-sign)', () => {
    expect(nativeSteps.map(({ s }) => String(s.with?.file_path).split('/').pop()).sort()).toEqual(
      [
        'conpty.node.dll',
        'conpty_console_list.node.dll',
        'launchsplash.node.dll',
        'pty.node.dll',
        'winpty-agent.exe',
        'winpty.dll',
      ],
    )
    for (const { s } of nativeSteps) expect(s.with?.malware_block).toBe(false)
  })

  it('signs the .node addons as .dll copies (eSigner refuses ".node") and copies them back before the check', () => {
    const stage = indexOf('Stage native addons as .dll copies for signing (Windows)')
    const back = indexOf('Put the signed addons back (Windows)')
    const addons = nativeSteps.filter(({ s }) => String(s.with?.file_path).includes('/signing-stage/'))
    expect(addons).toHaveLength(4)
    expect(stage).toBeLessThan(Math.min(...addons.map(n => n.i)))
    // Only win32-x64 is loaded by this x64 installer; the other prebuilds would ship unsigned.
    const drop = indexOf('Remove node-pty prebuilds for other platforms (Windows)')
    expect(drop).toBeLessThan(stage)
    expect(drop).toBeGreaterThan(indexOf('Verify inner Termpolis.exe is signed (Windows)'))
    expect(String(steps[drop].run)).toContain("-ne 'win32-x64'")
    expect(back).toBeGreaterThan(Math.max(...addons.map(n => n.i)))
    expect(back).toBeLessThan(indexOf('Verify every native binary is signed (Windows)'))
    for (const n of ['pty', 'conpty', 'conpty_console_list', 'launchsplash']) {
      expect(String(steps[stage].run)).toContain(`${n}.node`)
      expect(String(steps[back].run)).toContain(`${n}.node`)
    }
  })

  it('checks every native binary on disk, after they are signed and before the installer is packed', () => {
    const verify = indexOf('Verify every native binary is signed (Windows)')
    expect(verify).toBeGreaterThan(Math.max(...nativeSteps.map(n => n.i)))
    expect(verify).toBeLessThan(indexOf('Package — NSIS installer from signed dir (Windows)'))
    expect(nativeSteps[0].i).toBeGreaterThan(indexOf('Verify inner Termpolis.exe is signed (Windows)'))
    const run = String(steps[verify].run)
    expect(run).toContain('.node')
    expect(run).toContain('winpty-agent.exe')
    expect(run).toContain('-EnforcePublisher')
    expect(steps[verify]['continue-on-error']).toBeUndefined()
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
