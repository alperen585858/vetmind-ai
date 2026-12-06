import { expect, it } from 'vitest'
import { orthancSnippet } from './PacsConnectionCard'

it('builds an Orthanc DicomWeb server entry with the key as password', () => {
  const cfg = JSON.parse(orthancSnippet('https://vet.example/api/v1/dicomweb', 'vmp.a.b'))
  expect(cfg.DicomWeb.Servers.vetmind).toEqual({
    Url: 'https://vet.example/api/v1/dicomweb/',
    Username: 'vetmind',
    Password: 'vmp.a.b',
    HasDelete: false,
  })
})
