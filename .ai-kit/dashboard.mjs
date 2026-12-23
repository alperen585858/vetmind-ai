#!/usr/bin/env node
// A page on this computer that shows what the kit is doing and what it knows. One small server for all projects: each
// project answers through its own scripts, so the page keeps nothing and shows what is really there.
//   node .ai-kit/dashboard.mjs open           starts the server if none runs, adds this project and opens the browser
//   node .ai-kit/dashboard.mjs status | stop
//   node .ai-kit/dashboard.mjs data <part>    what the page is told about this project, as JSON
// It listens on 127.0.0.1 only and ends an hour after the last look. The page can hold work back - pause
// or stop a run, reject an idea or put it off - and nothing else: a start, a yes or a setting is given in Claude Code
// or in your terminal, where you are asked.
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, commonDir, isMain } from './lib.mjs'
import { SECTIONS, clean, section, stamp } from './overview.mjs'
import { cli } from './state.mjs'

/** Raised when the page or its questions change: a newer kit then replaces a server of an older one. */
export const EDITION = 2
const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE = { '/': 'index.html', '/app.js': 'app.js', '/advanced.js': 'advanced.js', '/data.js': 'data.js', '/ui.js': 'ui.js', '/words.js': 'words.js', '/charts.js': 'charts.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg' }
const TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const PORT = 4177
const IDLE = 60 * 60_000
const ENTRY = /^[0-9a-f]{8}$/
/** What the page may answer to an entry, and whether it takes a reason. */
const DECIDE = { dismiss: true, defer: true, low: false, normal: false }

/** A folder only this user can read. It is lost with a restart of the computer, which is all right. */
export function place(base = process.env.AI_KIT_DASHBOARD_DIR || join(tmpdir(), `ai-kit-${process.getuid?.() ?? 'user'}`)) {
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const s = lstatSync(base)
  if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) throw new Error(`${base} belongs to somebody else`)
  if (process.getuid && s.mode & 0o077) chmodSync(base, 0o700)
  return join(base, 'dashboard.json')
}
const known = () => { try { return JSON.parse(readFileSync(place(), 'utf8')) } catch { return null } }
const keep = (s) => { const p = place(); writeFileSync(`${p}.new`, JSON.stringify(s), { mode: 0o600 }); renameSync(`${p}.new`, p) }
const idOf = (path) => createHash('sha256').update(path).digest('hex').slice(0, 12)
const same = (a, b) => { const [x, y] = [a, b].map((t) => createHash('sha256').update(String(t ?? '')).digest()); return timingSafeEqual(x, y) }

/** Runs a script of a project in that project. Its own version answers, whatever version this server has. */
function ask(path, args) {
  const env = { ...process.env }
  // Set for the session that started this server; it would point every project at that one.
  delete env.CLAUDE_PROJECT_DIR
  return new Promise((yes, no) => {
    const child = spawn(process.execPath, args, { cwd: path, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d) => { if (err.length < 4000) err += d })
    child.on('error', no)
    child.on('close', (code) => (code === 0 ? yes(out) : no(new Error(err.trim().split('\n')[0]?.slice(0, 300) || `ended with ${code}`))))
  })
}

export function server({ key = randomBytes(24).toString('hex'), page = randomBytes(24).toString('hex'), projects = [], idle = IDLE } = {}) {
  const tickets = new Map()
  const list = new Map()
  const answers = new Map()
  const add = (path) => {
    const real = realpathSync(path)
    if (!existsSync(join(real, '.ai-kit/dashboard.mjs'))) throw new Error('the kit is not installed there, or a version without this page')
    list.set(idOf(real), real)
    return idOf(real)
  }
  for (const p of projects) try { add(p) } catch { /* moved or removed */ }
  let last = Date.now()
  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" })
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
  }
  const read = (req) => new Promise((yes, no) => { let t = ''; req.setEncoding('utf8').on('data', (d) => { t += d; if (t.length > 10_000) { no(new Error('too long')); req.destroy() } }).on('end', () => { try { yes(JSON.parse(t || '{}')) } catch { no(new Error('not JSON')) } }) })
  /** One question at a time per part; the same question within two seconds gets the same answer. */
  const data = (path, part, of = '') => {
    const name = `${path}\0${part}\0${of}`
    const had = answers.get(name)
    if (had && (had.open || Date.now() - had.at < 2000)) return had.promise
    const entry = { at: Date.now(), open: true, promise: ask(path, ['.ai-kit/dashboard.mjs', 'data', part, ...(of ? [of] : [])]).finally(() => { entry.open = false; entry.at = Date.now() }) }
    answers.set(name, entry)
    return entry.promise
  }
  const http = createServer(async (req, res) => {
    try {
      const { port } = http.address()
      // A page elsewhere can point its own name at this address. It cannot change what the browser says it asked for.
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return send(res, 421, { error: 'not for this address' })
      const url = new URL(req.url, `http://127.0.0.1:${port}`)
      const own = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
      if (req.method === 'POST' && req.headers.origin && !own.includes(req.headers.origin)) return send(res, 403, { error: 'from another page' })
      if (req.method === 'GET' && Object.hasOwn(PAGE, url.pathname)) return send(res, 200, readFileSync(join(HERE, 'dashboard', PAGE[url.pathname])), TYPE[extname(PAGE[url.pathname])])
      // The address that is opened carries a ticket for one visit instead of the key, which would stay in the history.
      if (req.method === 'POST' && url.pathname === '/api/enter') {
        const { ticket } = await read(req)
        const until = tickets.get(ticket)
        tickets.delete(ticket)
        return until > Date.now() ? send(res, 200, { key: page }) : send(res, 401, { error: 'this address was used already' })
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'nothing here' })
      // The page has a key of its own. What adds a project, whose scripts are then run, needs the one in the file only this user can read.
      const mine = same(req.headers['x-kit-key'], key)
      if (!mine && !same(req.headers['x-kit-key'], page)) return send(res, 401, { error: 'open the page with /dashboard' })
      if (!mine && ['/api/ticket', '/api/end'].includes(url.pathname)) return send(res, 403, { error: 'not from the page' })
      last = Date.now()
      const route = `${req.method} ${url.pathname}`
      if (route === 'GET /api/ping') return send(res, 200, { edition: EDITION, projects: [...list.values()] })
      if (route === 'POST /api/projects') { if (!mine) return send(res, 403, { error: 'not from the page' }); const id = add((await read(req)).path); keep({ ...known(), projects: [...list.values()] }); return send(res, 200, { id }) }
      if (route === 'POST /api/ticket') { const t = randomBytes(18).toString('hex'); tickets.set(t, Date.now() + 60_000); return send(res, 200, { ticket: t }) }
      if (route === 'POST /api/end') { send(res, 200, { ended: true }); setTimeout(() => http.emit('end'), 50); return }
      if (route === 'GET /api/projects') return send(res, 200, [...list].filter(([, path]) => existsSync(path)).map(([id, path]) => ({ id, name: basename(path) })))
      const id = url.searchParams.get('project')
      const path = list.get(id)
      if (!path || !existsSync(path)) return send(res, 404, { error: 'this project is not open here. Type /dashboard in it' })
      if (route === 'GET /api/stamp') return send(res, 200, { stamp: stamp(join(commonDir(path), 'ai-kit-learning')) })
      if (route === 'GET /api/data') {
        const part = url.searchParams.get('part')
        if (!/^[a-z]+$/.test(part ?? '')) return send(res, 400, { error: 'which part?' })
        try { return send(res, 200, await data(path, part, ENTRY.test(url.searchParams.get('id') ?? '') ? url.searchParams.get('id') : '')) } catch (error) { return send(res, 502, { error: clean(error.message) }) }
      }
      if (route === 'GET /api/picture') {
        const name = url.searchParams.get('name') ?? ''
        const file = join(commonDir(path), 'ai-kit-learning/pictures', name)
        if (!/^[\w.@ -]+\.(png|jpe?g|webp)$/i.test(name) || !existsSync(file) || lstatSync(file).isSymbolicLink()) return send(res, 404, { error: 'the picture is gone' })
        return send(res, 200, readFileSync(file), TYPE[extname(name).toLowerCase()])
      }
      if (route === 'POST /api/control') {
        // Only what holds work back. Whoever finds the key can then stop something, and never start it.
        const { action } = await read(req)
        if (!['pause', 'halt'].includes(action)) return send(res, 400, { error: 'the page can pause and stop. Everything else is said in Claude Code or in your terminal' })
        const said = await ask(path, ['.ai-kit/autopilot.mjs', action])
        answers.delete(`${path}\0now\0`)
        return send(res, 200, { said: clean(said.trim()).slice(0, 300) })
      }
      if (route === 'POST /api/intent') {
        // Only reads: what the words are taken for. Beginning it stays with whoever types them into Claude Code.
        const text = String((await read(req)).text ?? '').replace(/\s+/g, ' ').trim()
        if (!text || text.length > 600) return send(res, 400, { error: 'one or two sentences' })
        const u = JSON.parse(await ask(path, ['.ai-kit/intent.mjs', '--json', '--look', '--text', text]))
        return send(res, 200, clean({ wishes: u.objectives.map((o) => ({ say: o.say, act: o.act, sure: o.sure, about: o.refers?.title ?? null, changes: o.changes })), yes: u.yes, not: u.not, ask: u.ask && { why: u.ask.why, choice: u.ask.choice.map((x) => x.title) }, known: u.known.map((x) => x.lesson) }))
      }
      if (route === 'POST /api/decide') {
        // A no and a "not now" hold work back. A yes, and a place at the front, are asked for where they are typed.
        const { id: entry, action, why, until } = await read(req)
        const reason = String(why ?? '').replace(/\s+/g, ' ').replace(/^[\s-]+/, '').trim().slice(0, 300)
        if (!ENTRY.test(entry ?? '')) return send(res, 400, { error: 'which entry?' })
        const args = { dismiss: ['dismiss', entry, '--why', reason], defer: ['defer', entry, '--why', reason, ...(until ? ['--until', String(until)] : [])], low: ['prefer', entry, 'low'], normal: ['prefer', entry, 'normal'] }[Object.hasOwn(DECIDE, action) ? action : '']
        if (!args) return send(res, 400, { error: 'the page can reject, put off and put last. A yes is given in Claude Code or in your terminal' })
        if (DECIDE[action] && !reason) return send(res, 400, { error: 'a reason is needed: the next look learns from it' })
        if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return send(res, 400, { error: 'until: a day' })
        await ask(path, ['.ai-kit/discover.mjs', ...args])
        for (const k of answers.keys()) if (k.startsWith(`${path}\0`)) answers.delete(k)
        return send(res, 200, { said: { dismiss: 'Rejected. It will not be suggested again while its evidence is the same', defer: until ? `Put off until ${until}` : 'Put off', low: 'It goes last now', normal: 'It goes by its worth again' }[action] })
      }
      return send(res, 404, { error: 'nothing here' })
    } catch (error) { if (!res.headersSent) send(res, 400, { error: clean(String(error.message)).slice(0, 300) }); else res.end() }
  })
  const watch = setInterval(() => { if (Date.now() - last > idle) http.emit('end') }, Math.min(60_000, idle))
  watch.unref()
  http.on('close', () => clearInterval(watch))
  return { http, key, add, projects: () => [...list.values()] }
}

async function serve() {
  const before = known()
  if (await alive(before)) return 'one runs already'
  const s = server({ projects: before?.projects ?? [] })
  const listen = (port) => new Promise((yes, no) => { s.http.once('error', no); s.http.listen(port, '127.0.0.1', () => { s.http.off('error', no); yes() }) })
  // Taken: by a second start of the same moment, which is enough for both, or by some other program.
  try { await listen(PORT) } catch { await wait(500); if (await alive(known())) return 'one runs already'; await listen(0) }
  const me = { pid: process.pid, port: s.http.address().port, key: s.key, edition: EDITION, projects: s.projects() }
  keep(me)
  const end = () => { if (known()?.pid === process.pid) rmSync(place(), { force: true }); process.exit(0) }
  s.http.on('end', end)
  process.on('SIGTERM', end)
  process.on('SIGINT', end)
  return ''
}

const call = async (s, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${s.port}${path}`, { method, headers: { 'x-kit-key': s.key, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000) })
  const answer = await res.json()
  if (!res.ok) throw new Error(answer.error)
  return answer
}
const alive = async (s) => { if (!s?.port) return null; try { return await call(s, 'GET', '/api/ping') } catch { return null } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
function show(url) {
  const [program, args] = { darwin: ['open', [url]], win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] }[process.platform] ?? ['xdg-open', [url]]
  return new Promise((yes) => { const p = spawn(process.env.AI_KIT_DASHBOARD_BROWSER || program, args, { stdio: 'ignore', detached: true }); p.on('error', () => yes(false)); p.on('spawn', () => { p.unref(); yes(true) }) })
}

export async function main(argv, cwd = ROOT) {
  const [command = 'open', what, entry] = argv
  if (command === 'data') return JSON.stringify(section(what, cwd, entry))
  if (command === 'serve') return serve()
  let s = known()
  let up = await alive(s)
  if (command === 'status') return up ? `runs at http://127.0.0.1:${s.port}/ with ${up.projects.length} project(s); it ends an hour after the last look` : 'does not run: node .ai-kit/dashboard.mjs open'
  if (command === 'stop') { if (up) await call(s, 'POST', '/api/end'); return up ? 'ended' : 'does not run' }
  if (command !== 'open') throw new Error(`commands: open, status, stop, data <${Object.keys(SECTIONS).join('|')}>`)
  if (up && up.edition < EDITION) { await call(s, 'POST', '/api/end'); await wait(300); keep({ projects: up.projects }); up = null }
  if (!up) {
    const env = { ...process.env }
    delete env.CLAUDE_PROJECT_DIR
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { cwd: tmpdir(), env, detached: true, stdio: 'ignore' }).unref()
    for (let i = 0; i < 50 && !up; i++) { await wait(100); s = known(); up = await alive(s) }
    if (!up) throw new Error('the server did not start. To see why: node .ai-kit/dashboard.mjs serve')
  }
  const { id } = await call(s, 'POST', '/api/projects', { path: cwd })
  const { ticket } = await call(s, 'POST', '/api/ticket')
  const shown = await show(`http://127.0.0.1:${s.port}/#${id}.${ticket}`)
  return shown ? `The dashboard of ${basename(cwd)} is open in your browser (http://127.0.0.1:${s.port}/, only on this computer).` : `No browser could be started. Type this in your own terminal: node .ai-kit/dashboard.mjs open`
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
