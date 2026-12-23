// Asking the local server. The page keeps nothing but the key of this tab and what it read last.
import { h } from '/charts.js'
import { at, language, say } from '/ui.js'
const $ = (id) => document.getElementById(id)
export const door = { key: null, reload: async () => {} }

export async function api(path, body) {
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { ...(door.key ? { 'x-kit-key': door.key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const answer = await res.json().catch(() => ({ error: `answer ${res.status}` }))
  if (!res.ok) throw Object.assign(new Error(answer.error), { status: res.status })
  return answer
}
export const of = (path) => `${path}${path.includes('?') ? '&' : '?'}project=${at.project}`
const read = new Map()
export const had = (part) => read.get(`${at.project}/${part}`)
export async function get(part, id) {
  const project = at.project
  const answer = await api(of(`/api/data?part=${part}${id ? `&id=${id}` : ''}`))
  if (!id) read.set(`${project}/${part}`, answer.data)
  return answer
}
export function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true }, 5000) }
/** A button that holds a session back. Nothing on this page lets one begin or go on. */
export const act = (action, text) => h('button', { type: 'button', 'data-id': `act-${action}`, onclick: async (e) => {
  if (action === 'halt' && !confirm(say.reallyStop)) return
  e.target.disabled = true
  try { await api(of('/api/control'), { action }); await door.reload(true) } catch (error) { toast(error.message); e.target.disabled = false }
} }, text)
export function picture(name, alt) {
  const img = h('img', { alt, loading: 'lazy' })
  fetch(of(`/api/picture?name=${encodeURIComponent(name)}`), { headers: { 'x-kit-key': door.key } }).then(async (r) => { if (r.ok) img.src = URL.createObjectURL(await r.blob()); else img.replaceWith(h('p', { class: 'note' }, alt)) }).catch(() => {})
  return img
}
export const spoken = (n) => { const m = Math.round(n ?? 0); return m < 60 ? say.minutes(m) : say.hours(Math.floor(m / 60), m % 60) }
export const date = (iso, long = true) => (iso ? new Date(iso).toLocaleDateString(language.now === 'tr' ? 'tr' : 'en-GB', long ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short' }) : null)
