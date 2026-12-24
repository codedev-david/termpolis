// Electron main for the export-page specs' `electron` project: one plain window, as a person opening the exported
// page in an Electron shell would get. `electron electronHost.cjs <file>` opens that file; with no file the window
// starts on about:blank, so a spec can attach its request log, routes and init scripts first and then navigate.
// Software GL (SwiftShader), as in tests/e2e/fixtures/world-harness-main.cjs, so a runner with no GPU still gets WebGL.
// Not on macOS: a Mac always has a GPU (the CI runner's is Apple's paravirtual one, which Chrome's tests use too), and in
// software the map's first draw alone held the page for 1.9-3.7 s on that runner, against 0.3-0.9 s on its GPU, once
// another page had been open (E2E soak 51601350661, 32 paired loads). On a slow runner that broke smart Ask's 6 s budget
// with time no person's Mac spends (Tests run 51589085998, twice).
const { app, BrowserWindow } = require('electron')
const path = require('path')

if (process.platform !== 'darwin') {
  app.commandLine.appendSwitch('use-angle', 'swiftshader')
  app.commandLine.appendSwitch('enable-unsafe-swiftshader')
  app.commandLine.appendSwitch('ignore-gpu-blocklist')
}

const file = process.argv.slice(2).find((a) => !a.startsWith('-') && a.toLowerCase().endsWith('.html'))

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    useContentSize: true,
    backgroundColor: '#010409',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  void (file ? win.loadFile(path.resolve(file)) : win.loadURL('about:blank'))
})

app.on('window-all-closed', () => app.quit())
