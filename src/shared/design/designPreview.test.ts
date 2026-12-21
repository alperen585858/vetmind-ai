import { describe, expect, it } from 'vitest'
import { designPersonName, resolveDesignSignIn, usesTrialName } from './designPreview'

describe('design preview sign-in', () => {
  it('signs the trial person in as the demo vet, with the new design', () => {
    expect(resolveDesignSignIn(' Tasarim@demo.local ', true)).toEqual({ email: 'vet@demo.local', design: 'new' })
  })

  it('leaves every other account as it is', () => {
    expect(resolveDesignSignIn('vet@demo.local', true)).toEqual({ email: 'vet@demo.local' })
  })

  it('is an unknown address outside demo mode', () => {
    expect(resolveDesignSignIn('tasarim@demo.local', false)).toEqual({ email: 'tasarim@demo.local' })
  })

  it('keeps the trial name out of the shared settings in the vet role only', () => {
    expect(usesTrialName('new', 'vet')).toBe(true)
    expect(usesTrialName('new', 'expert')).toBe(false)
    expect(usesTrialName(undefined, 'vet')).toBe(false)
  })

  it('names the trial person only in the vet role and only with the new design', () => {
    expect(designPersonName('new', 'vet', 'Dr. Elif Kaya')).toBe('Dr. Tasarım')
    expect(designPersonName('new', 'expert', 'Prof. Dr. Ahmet Demir')).toBe('Prof. Dr. Ahmet Demir')
    expect(designPersonName(undefined, 'vet', 'Dr. Elif Kaya')).toBe('Dr. Elif Kaya')
  })
})
