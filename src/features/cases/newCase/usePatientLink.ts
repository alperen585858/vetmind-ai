import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { BackendPatient, Patient } from '../../../shared/types'
import { toBackendSpecies, updatePatient } from '../../../shared/api'
import { fromBackendSpecies, patientFormFromRecord } from '../../../shared/lib/patientLib'
import { patientIdentityMatches } from '../../../shared/lib/patientIdentity'

/** Explicit reconciliation of a selected patient; typing never updates a clinic record. */
export function usePatientLink(patient: Patient, setPatient: Dispatch<SetStateAction<Patient>>) {
  const [linkedPatient, setLinkedState] = useState<BackendPatient | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const revision = useRef(0)
  const pending = useRef(false)
  useEffect(() => () => { revision.current += 1 }, [])

  const setLinkedPatient = (record: BackendPatient | null) => {
    revision.current += 1
    pending.current = false
    setSaving(false)
    setSaveFailed(false)
    setLinkedState(record)
  }
  const pickPatient = (record: BackendPatient | null) => {
    setLinkedPatient(record)
    if (record) setPatient((current) => patientFormFromRecord(current, record))
  }
  const restoreIdentity = () => {
    if (!linkedPatient || pending.current) return
    setPatient((current) => ({ ...current, name: linkedPatient.name, species: fromBackendSpecies(linkedPatient.species) }))
    setSaveFailed(false)
  }
  const conflict = linkedPatient !== null && !patientIdentityMatches(patient, linkedPatient)
  const updateIdentity = async () => {
    if (!linkedPatient || !conflict || !patient.name.trim() || pending.current) return
    const selectedRevision = revision.current
    pending.current = true
    setSaving(true)
    setSaveFailed(false)
    try {
      // Only identity fields being reconciled are changed. Breed, microchip and clinic
      // identifiers must not be accidentally overwritten by a new-case form snapshot.
      const updated = await updatePatient(linkedPatient.patient_id, {
        name: patient.name.trim(), species: toBackendSpecies(patient.species),
      })
      if (selectedRevision === revision.current) setLinkedState(updated)
    } catch {
      if (selectedRevision === revision.current) setSaveFailed(true)
    } finally {
      if (selectedRevision === revision.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }
  return { linkedPatient, setLinkedPatient, pickPatient, conflict, saving, saveFailed, restoreIdentity, updateIdentity }
}
