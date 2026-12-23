/**
 * Ports for the servers the browser tests start: the usual 8000 and 5173, or a free pair when
 * somebody (a running `npm run dev`) holds one of them. Used by playwright.config.ts.
 */
import { createServer } from 'node:net'

const USUAL = { api: 8000, web: 5173 }
/** Away from 5180-5191 and 8010-8021, which other test servers of this project use. */
const OTHER = { api: 8040, web: 5240 }

/** Can this port be opened on this computer? */
export const isFree = (port) => new Promise((resolve) => {
  const server = createServer()
  server.once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
})

/** @returns {Promise<{api: number, web: number, moved: boolean}>} */
export async function choosePorts(free = isFree) {
  if ((await free(USUAL.api)) && (await free(USUAL.web))) return { ...USUAL, moved: false }
  for (let i = 0; i < 40; i++) {
    const [api, web] = [OTHER.api + i, OTHER.web + i]
    if ((await free(api)) && (await free(web))) return { api, web, moved: true }
  }
  throw new Error(`No free ports for the browser tests from ${OTHER.api} and ${OTHER.web} on. Stop servers that are no longer needed.`)
}
