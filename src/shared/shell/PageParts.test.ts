import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PAGE_PARTS } from '../../app/pageParts'
import { EMPTY_PAGE_PARTS, PagePartsProvider, usePageParts, type PageParts } from './PageParts'

function Probe() {
  const { CareBoard } = usePageParts()
  return createElement('div', null, createElement(CareBoard))
}

describe('page parts', () => {
  it('render nothing without the app registry', () => {
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<div></div>')
  })

  it('come from the provider when the app gives them', () => {
    const parts: PageParts = { ...EMPTY_PAGE_PARTS, CareBoard: () => createElement('span', null, 'care') }
    const html = renderToStaticMarkup(createElement(PagePartsProvider, { parts, children: createElement(Probe) }))
    expect(html).toBe('<div><span>care</span></div>')
  })

  it('the app registry fills every part', () => {
    expect(Object.keys(PAGE_PARTS).sort()).toEqual(Object.keys(EMPTY_PAGE_PARTS).sort())
    for (const part of Object.values(PAGE_PARTS)) expect(typeof part).toBe('function')
    for (const [name, part] of Object.entries(PAGE_PARTS)) {
      expect(part, name).not.toBe(EMPTY_PAGE_PARTS[name as keyof PageParts])
    }
  })
})
