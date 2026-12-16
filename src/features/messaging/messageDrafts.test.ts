import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useMessageDraft } from './messageDrafts'

let draft = ''
let write: (text: string) => void
function Page({ person, thread }: { person: string; thread?: string }) {
  ;[draft, write] = useMessageDraft(person, thread)
  return null
}

/** Opens the page anew, as the app does on every change of address. */
async function open(person: string, thread?: string) {
  await act(async () => void create(createElement(Page, { person, thread })))
}

it('gives a draft back only to the same person in the same conversation', async () => {
  await open('vet', 'a')
  await act(async () => write('for a'))
  expect(draft).toBe('for a')

  await open('vet', 'b')
  expect(draft).toBe('')
  await open('somebody else', 'a')
  expect(draft).toBe('')
  await open('vet')
  await act(async () => write('nowhere'))
  expect(draft).toBe('')
  await open('', 'a')
  expect(draft).toBe('')

  await open('vet', 'a')
  expect(draft).toBe('for a')
  await act(async () => write(''))
  await open('vet', 'a')
  expect(draft).toBe('')
})
