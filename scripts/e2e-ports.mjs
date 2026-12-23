/**
 * Ports for the servers the browser tests start: the usual 8000 and 5173, or a free pair when
 * somebody (a running `npm run dev`) holds one of them. Used by playwright.config.ts.
 */
import { connect, createServer } from 'node:net'

const USUAL = { api: 8000, web: 5173 }
/** Away from 5180-5191 and 8010-8021, which other test servers of this project use. */
const OTHER = { api: 8040, web: 5240 }

/** Does a server answer here? One that listens on every address (0.0.0.0) does not stop us from opening the port. */
const answers = (port) => new Promise((resolve) => {
  const socket = connect({ port, host: '127.0.0.1' })
  const end = (result) => { socket.destroy(); resolve(result) }
  socket.setTimeout(1000, () => end(true))
  socket.once('connect', () => end(true))
  socket.once('error', () => end(false))
})
const opens = (port) => new Promise((resolve) => {
  const server = createServer()
  server.once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
})
/** Can the tests start a server of their own on this port? */
export const isFree = async (port) => !(await answers(port)) && opens(port)

/** @returns {Promise<{api: number, web: number, moved: boolean}>} */
export async function choosePorts(free = isFree) {
  if ((await free(USUAL.api)) && (await free(USUAL.web))) return { ...USUAL, moved: false }
  for (let i = 0; i < 40; i++) {
    const [api, web] = [OTHER.api + i, OTHER.web + i]
    if ((await free(api)) && (await free(web))) return { api, web, moved: true }
  }
  throw new Error(`No free ports for the browser tests from ${OTHER.api} and ${OTHER.web} on. Stop servers that are no longer needed.`)
}
