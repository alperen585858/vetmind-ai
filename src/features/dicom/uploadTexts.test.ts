import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import en from '../../i18n/en.json'

// #44: these screens took their words from the code, so English users saw Turkish.
const FILES = [
  'src/features/dicom/SeriesExplorer.tsx',
  'src/features/dicom/upload/DemoDicomSets.tsx',
  'src/features/dicom/upload/DicomDropZone.tsx',
  'src/features/reports/ApprovedReportFigures.tsx',
  'src/features/admin/SystemStatus.tsx',
  'src/shared/ui/ReportDocumentEditor.tsx',
  'src/shared/ui/CitedText.tsx',
]
const TURKISH = /[çğışöüÇĞİŞÖÜ]/

it.each(FILES)('%s has no Turkish screen text of its own', (file) => {
  const lines = readFileSync(file, 'utf8').split('\n')
  // 'Diğer dosyalar' only names the group; the screen shows seriesExplorer.otherFiles.
  expect(lines.filter((l) => TURKISH.test(l) && !/^\s*(\/\/|\/?\*)/.test(l) && !l.includes("'Diğer dosyalar'"))).toEqual([])
})

it('the English upload texts are English', () => {
  expect(JSON.stringify([en.dicomUpload, en.seriesExplorer, en.reportFigures])).not.toMatch(TURKISH)
})
