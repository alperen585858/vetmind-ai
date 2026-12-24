import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { VetCase } from '../../../shared/types'
import { SourcesView } from './RagTab'

vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../../shared/shell/AppContext', () => ({ useApp: () => ({ kbSources: [], openSource: () => undefined }) }))

const page = (rag_search_limited: boolean) => {
  const c = { backendDraft: { rag_citations: [], generation: { rag_search_limited } } } as unknown as VetCase
  return renderToStaticMarkup(createElement(SourcesView, { c }))
}

it('says that the search did not work instead of only "no sources"', () => {
  expect(page(true)).toContain('readingRoom.sources.limited')
  expect(page(true)).not.toContain('cases.detail.noCitationsBody')
  expect(page(false)).toContain('cases.detail.noCitationsBody')
  expect(page(false)).not.toContain('readingRoom.sources.limited')
})
