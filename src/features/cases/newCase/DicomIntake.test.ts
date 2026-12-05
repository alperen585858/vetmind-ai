import { createElement, type ComponentProps } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { DicomIntake } from './DicomIntake'
import { checkPatientMatch } from '../../../shared/lib/dicomPatientCheck'
import { summarizeSelection } from '../../../shared/lib/dicomIntakeSummary'

vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key }) }))
vi.mock('../../../shared/dicom/DicomViewer', () => ({ DicomViewer: () => null }))

function props(): ComponentProps<typeof DicomIntake> {
  return {
    species: 'Köpek', dicomFiles: [], dicomPreview: null, submitting: false,
    imagingConsent: false, setImagingConsent: vi.fn(), onAddFiles: vi.fn(), onRemoveFile: vi.fn(),
    onClearAll: vi.fn(), onPreviewMetadata: vi.fn(), uploadPct: null, selectionSummary: null,
    patientCheck: checkPatientMatch({ name: 'Fındık', species: 'Köpek' }, []), patientName: 'Fındık', onEditPatient: vi.fn(),
    viewer: { frames: [], framesLoading: false, activeSeriesKey: null, activeSopUid: null, focusSopUid: null,
      focusRequestId: 0, onActiveFrameChange: vi.fn(), selectInstance: vi.fn(), resetSelection: vi.fn() },
  }
}

describe('DICOM selection feedback', () => {
  it('shows the reason and filename immediately when no file is accepted', async () => {
    const p = props()
    p.selectionSummary = summarizeSelection(0, [{ name: 'wrong.txt', reason: 'not_dicom' }])
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    expect(tree.root.findAllByProps({ 'data-testid': 'dicom-selection-summary' })).toHaveLength(1)
    const text = JSON.stringify(tree.toJSON())
    expect(text).toContain('newCase.skipReason.not_dicom')
    expect(text).toContain('wrong.txt')
    expect(text).toContain('newCase.selectionNothingAdded')
    expect(tree.root.findAllByProps({ 'aria-expanded': true })).toHaveLength(1)
    await act(async () => tree.unmount())
  })

  it('does not show a result before a selection occurs', async () => {
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, props())) })
    expect(tree.root.findAllByProps({ 'data-testid': 'dicom-selection-summary' })).toHaveLength(0)
    await act(async () => tree.unmount())
  })

  it('reopens explanations for a new rejected-only selection after manual collapse', async () => {
    const p = props()
    p.selectionSummary = summarizeSelection(0, [{ name: 'first.txt', reason: 'not_dicom' }])
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    await act(async () => tree.root.findByProps({ 'aria-expanded': true }).props.onClick())
    expect(JSON.stringify(tree.toJSON())).not.toContain('first.txt')
    p.selectionSummary = summarizeSelection(0, [{ name: 'second.dcm', reason: 'empty' }])
    await act(async () => tree.update(createElement(DicomIntake, p)))
    expect(JSON.stringify(tree.toJSON())).toContain('second.dcm')
    expect(JSON.stringify(tree.toJSON())).toContain('newCase.skipReason.empty')
    await act(async () => tree.unmount())
  })
})
