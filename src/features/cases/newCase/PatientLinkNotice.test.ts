import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { BackendPatient } from '../../../shared/types'
import { EMPTY_PATIENT } from './constants'
import { PatientLinkNotice } from './PatientLinkNotice'
vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key }) }))

it('shows both identities and exposes three explicit choices', async () => {
  const onRestore = vi.fn(), onNewPatient = vi.fn(), onUpdate = vi.fn()
  const props = { patient: { ...EMPTY_PATIENT, name: 'Pamuk' }, record: { name: 'Fındık', species: 'canine' } as BackendPatient,
    saving: false, saveFailed: false, onRestore, onNewPatient, onUpdate }
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(PatientLinkNotice, props)) })
  expect(JSON.stringify(tree.toJSON())).toContain('Pamuk')
  expect(JSON.stringify(tree.toJSON())).toContain('Fındık')
  const buttons = tree.root.findAllByType('button')
  for (const button of buttons) await act(async () => button.props.onClick())
  expect(onRestore).toHaveBeenCalledOnce()
  expect(onNewPatient).toHaveBeenCalledOnce()
  expect(onUpdate).toHaveBeenCalledOnce()
  await act(async () => tree.update(createElement(PatientLinkNotice, { ...props, saving: true })))
  expect(tree.root.findAllByType('button').every((button) => button.props.disabled)).toBe(true)
  await act(async () => tree.update(createElement(PatientLinkNotice, { ...props, saveFailed: true, patient: { ...props.patient, name: '' } })))
  expect(JSON.stringify(tree.toJSON())).toContain('patients.identityConflict.saveFailed')
  expect(tree.root.findAllByType('button')[2]!.props.disabled).toBe(true)
  await act(async () => tree.unmount())
})
