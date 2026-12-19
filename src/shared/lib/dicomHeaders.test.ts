import { describe, expect, it } from 'vitest'
import { asFile, syntheticDicom } from './__fixtures__/syntheticDicom'
import { HEADER_PROBE_BYTES, decodedBytesEstimate, headerPlaceholderFrame, headerSeriesKey, readDicomHeader, readDicomHeaders, readHeaderUncached } from './dicomHeaders'
import { dicomSourceFileOf } from './dicomSourceFile'
import { checkPatientMatch } from './dicomPatientCheck'

const dcm = (o: Partial<Parameters<typeof syntheticDicom>[0]> = {}, name = 'a.dcm') =>
  asFile(syntheticDicom({ rows: 2, cols: 2, samples: [0, 1, 2, 3], ...o }), name)

describe('readDicomHeader', () => {
  it('reads patient and series tags without decoding pixels', async () => {
    const h = await readDicomHeader(dcm({ patientName: 'DEMIR^KARABAS', patientSpecies: 'Canine', seriesInstanceUid: '9.8.7', sopInstanceUid: '1.1.1' }))
    expect(h).toMatchObject({ ok: true, patientName: 'DEMIR^KARABAS', patientSpecies: 'Canine', seriesInstanceUid: '9.8.7', sopInstanceUid: '1.1.1', modality: 'MR', rows: 2, cols: 2 })
    expect(headerSeriesKey(h)).toBe('9.8.7')
  })

  it('reads the patient details a new case can be filled from', async () => {
    const h = await readDicomHeader(
      dcm({
        patientName: 'DEMIR^KARABAS',
        patientSex: 'M',
        patientAge: '006Y',
        patientWeight: '31.5',
        patientSpecies: 'Canine',
        patientNeutered: 'UNALTERED',
        patientBreed: 'KANGAL',
        responsiblePerson: 'DEMIR^ALI',
      }),
    )
    expect(h).toMatchObject({
      patientSex: 'M',
      patientAge: '006Y',
      patientWeight: '31.5',
      patientNeutered: 'UNALTERED',
      patientBreed: 'KANGAL',
      responsiblePerson: 'DEMIR^ALI',
    })
  })

  it('reads only the start of a large file', async () => {
    const big = dcm({ rows: 512, cols: 512, samples: new Array(512 * 512).fill(7), patientName: 'X^PAMUK' })
    expect(big.size).toBeGreaterThan(HEADER_PROBE_BYTES)
    const h = await readDicomHeader(big)
    expect(h.patientName).toBe('X^PAMUK')
    expect(decodedBytesEstimate(h)).toBe(512 * 512 * 4)
  })

  it('falls back to the whole file when the header is longer than the probe', async () => {
    // Species (0010,2201) sits after a 2 KB name, beyond a 1 KB probe.
    const file = dcm({ patientName: `OWNER^${'Y'.repeat(2048)}`, patientSpecies: 'Feline' })
    const h = await readHeaderUncached(file, 1024)
    expect(h.ok).toBe(true)
    expect(h.patientSpecies).toBe('Feline')
  })

  it('marks unreadable files without throwing', async () => {
    const h = await readDicomHeader(new File([new Uint8Array(300)], 'junk.dcm'))
    expect(h.ok).toBe(false)
  })

  it('is cached per file object', async () => {
    const file = dcm()
    expect(readDicomHeader(file)).toBe(readDicomHeader(file))
  })
})

describe('whole-selection checks use headers, not the viewer budget', () => {
  it('finds a different animal far beyond the first 96 files', async () => {
    const files = Array.from({ length: 150 }, (_, i) =>
      dcm({ patientName: i === 140 ? 'DEMIR^KARABAS' : 'YILMAZ^FINDIK', sopInstanceUid: `1.${i}` }, `IM${i}.dcm`))
    const headers = await readDicomHeaders(files)
    expect(headers).toHaveLength(150)
    expect(checkPatientMatch({ name: 'Fındık', species: 'Köpek' }, headers).multiplePatients).toBe(true)
    // The old behaviour: only the viewer's first 96 files were checked.
    expect(checkPatientMatch({ name: 'Fındık', species: 'Köpek' }, headers.slice(0, 96)).multiplePatients).toBe(false)
  })

  it('placeholder frames keep their source file and carry no pixels', async () => {
    const file = dcm({ seriesInstanceUid: '5.5' })
    const frame = headerPlaceholderFrame(file, await readDicomHeader(file))
    expect(frame.ok).toBe(false)
    expect(frame.pixels).toBeUndefined()
    expect(frame.seriesInstanceUid).toBe('5.5')
    expect(dicomSourceFileOf(frame)).toBe(file)
  })
})
