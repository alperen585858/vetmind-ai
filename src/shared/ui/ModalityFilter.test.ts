import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { createTranslator } from '../../i18n'
import { ModalityFilter } from './ModalityFilter'

vi.mock('../shell/LocaleContext', () => ({
  useLocale: () => ({ locale: 'tr', t: createTranslator('tr') }),
}))

const render = (props: Partial<Parameters<typeof ModalityFilter>[0]> = {}) =>
  renderToStaticMarkup(createElement(ModalityFilter, { value: '', onChange: () => {}, ...props }))

it('offers every modality and marks only the chosen one', () => {
  const html = render({ value: 'CT' })
  expect(html.match(/role="radio"/g)).toHaveLength(4)
  expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
  expect(html).toMatch(/aria-checked="true"[^>]*>BT</)
})

it('marks the first choice when nothing is filtered', () => {
  expect(render().indexOf('aria-checked="true"')).toBeLessThan(render().indexOf('aria-checked="false"'))
})

it('shows icons only where the page gives them', () => {
  const icon = (name: string) => createElement('i', { 'data-icon': name })
  expect(render()).not.toContain('<i ')
  const html = render({ icons: { '': icon('all'), MR: icon('mr'), CT: icon('ct'), XR: icon('xr') } })
  expect(html.match(/<i /g)).toHaveLength(4)
})
