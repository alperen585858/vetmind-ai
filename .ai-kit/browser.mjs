// Opens a page in a browser that is installed already, without a window, runs one expression in it and takes a
// picture. No dependency: Chrome, Chromium and Edge speak over two pipes. A fresh profile, so nobody is signed in.
// Only pages of this machine; for everything else a person or an agent uses the browser they have.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLACES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
}
/** The browser that Playwright brought along, newest first. */
function bundled() {
  const root = { darwin: join(homedir(), 'Library/Caches/ms-playwright'), linux: join(homedir(), '.cache/ms-playwright'), win32: join(homedir(), 'AppData/Local/ms-playwright') }[process.platform]
  if (!root || !existsSync(root)) return []
  const inside = ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/headless_shell', 'chrome-mac/headless_shell', 'chrome-win/headless_shell.exe']
  return readdirSync(root).filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])).flatMap((d) => inside.map((p) => join(root, d, p)))
}
/** @returns the path of a browser, or null. configured: "interface.browser" of the settings. */
export const browser = (configured = null) => [...(configured ? [configured] : [...bundled(), ...(PLACES[process.platform] ?? [])])].find((p) => existsSync(p)) ?? null

/** Null for a page that may be opened from here, otherwise why not. */
export function foreign(url, root) {
  let u
  try { u = new URL(url) } catch { return 'not an address: http://localhost:3000/ or file:///...' }
  if (u.protocol === 'file:') { try { const p = realpathSync(fileURLToPath(u)); return p.startsWith(realpathSync(root) + sep) ? null : 'a file outside of this project' } catch { return 'no such file' } }
  if (!['http:', 'https:'].includes(u.protocol)) return 'only http, https and file'
  return /^(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.localhost|[\w.-]+\.test)$/i.test(u.hostname) ? null : `${u.hostname} is not on this machine. Use a browser of your own, with "measure" and "enter"`
}

/**
 * looks: [{width, height}]. Returns for each {value, picture} - what the expression returned and a PNG as a Buffer.
 * root: the project; then the page may lead nowhere foreign() would refuse. A page the server answers with an error, or
 * one that leads away, is no look at the view.
 * settle: milliseconds without anything loading before it counts as ready.
 */
export async function visit(url, looks, expression, { path, root = null, seconds = 40, settle = 400, dark = false } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'ai-kit-browser-'))
  const args = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio', '--hide-scrollbars', '--force-color-profile=srgb']
  const child = spawn(path, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const gone = new Promise((_, no) => { child.on('error', (e) => no(new Error(`the browser does not start: ${e.message}`))); child.on('exit', (code) => no(new Error(`the browser stopped (${code})`))) })
  gone.catch(() => {})
  let timer
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not ready after ${seconds} seconds`)), seconds * 1000) })
  late.catch(() => {})
  const waiting = new Map()
  const listeners = new Set()
  let n = 0
  let rest = ''
  child.stdio[3].on('error', () => {})
  child.stdio[4].setEncoding('utf8').on('data', (d) => {
    const parts = (rest + d).split('\0')
    rest = parts.pop()
    for (const p of parts) { const m = JSON.parse(p); if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w?.no(new Error(m.error.message)) : w?.yes(m.result) } else for (const l of listeners) l(m) }
  })
  const send = (method, params = {}, sessionId) => Promise.race([gone, late, new Promise((yes, no) => { const id = ++n; waiting.set(id, { yes, no }); child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`) })])
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const tell = (method, params) => send(method, params, sessionId)
    const loading = new Set()
    let last = Date.now()
    let loaded = false
    let broken = null
    let refused = null
    let answer = null
    listeners.add((m) => {
      if (m.method === 'Page.javascriptDialogOpening') tell('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
      if (m.method === 'Network.responseReceived' && m.params.type === 'Document' && m.params.frameId === targetId) answer = m.params.response.status
      if (m.method === 'Fetch.requestPaused') {
        const { requestId, frameId, request } = m.params
        const no = root && frameId === targetId ? foreign(request.url, root) : null
        if (no) refused ??= `it leads to ${request.url.slice(0, 120)}: ${no}`
        tell(...(no ? ['Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }] : ['Fetch.continueRequest', { requestId }])).catch(() => {})
      }
      if (m.method === 'Network.requestWillBeSent') { loading.add(m.params.requestId); last = Date.now() }
      if (['Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) { loading.delete(m.params.requestId); last = Date.now() }
      if (m.method === 'Page.loadEventFired') { loaded = true; last = Date.now() }
      if (m.method === 'Runtime.exceptionThrown') broken ??= m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text
    })
    for (const d of ['Page', 'Network', 'Runtime']) await tell(`${d}.enable`)
    if (root) await tell('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] })
    if (dark) await tell('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
    const out = []
    for (const { width, height } of looks) {
      loaded = false; loading.clear(); broken = null; answer = null
      // A narrow window and not a phone: a phone zooms out until a page that is too wide fits, which hides the fault.
      await tell('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      const went = await tell('Page.navigate', { url })
      if (refused) throw new Error(`${url} is not looked at: ${refused}`)
      if (went.errorText) throw new Error(`${url}: ${went.errorText}`)
      // A page that keeps a connection open never becomes quiet, so quiet is waited for five seconds at most.
      for (let since = null; ;) { if (loaded) since ??= Date.now(); if (loaded && ((!loading.size && Date.now() - last >= settle) || Date.now() - since > 5000)) break; await Promise.race([gone, late, new Promise((r) => setTimeout(r, 50))]) }
      const { frameTree } = await tell('Page.getFrameTree')
      const away = root && !refused ? foreign(frameTree.frame.url, root) : null
      if (refused || away) throw new Error(`${url} is not looked at: ${refused ?? `it leads to ${frameTree.frame.url.slice(0, 120)}: ${away}`}`)
      if (answer >= 400) throw new Error(`${url} answers with ${answer}, so this is the page of an error and not the view`)
      const r = await tell('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error(`the page did not answer: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
      const shot = await tell('Page.captureScreenshot', { format: 'png' })
      out.push({ width, value: r.result.value, picture: Buffer.from(shot.data, 'base64'), broken })
    }
    return out
  } finally {
    clearTimeout(timer)
    const ended = new Promise((r) => { child.on('exit', r); setTimeout(r, 3000) })
    child.kill()
    await ended
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
