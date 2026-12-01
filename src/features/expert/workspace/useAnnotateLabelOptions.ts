import { useEffect, useMemo, useState } from 'react'
import { fetchLabelCatalog, type LabelCatalogEntry } from '../../../shared/api'
import type { AnnotateLabelOption } from '../../../shared/dicom/DicomViewer'
import type { VetCase } from '../../../shared/types'

let catalogCache: LabelCatalogEntry[] | null = null

/** Choices under a new box: this case's findings first, then the finding-type catalog. */
export function useAnnotateLabelOptions(c: VetCase | undefined, locale: string): AnnotateLabelOption[] {
  const [catalog, setCatalog] = useState<LabelCatalogEntry[]>(catalogCache ?? [])

  useEffect(() => {
    if (catalogCache) return
    void fetchLabelCatalog()
      .then((rows) => {
        catalogCache = rows
        setCatalog(rows)
      })
      .catch(() => setCatalog([]))
  }, [])

  const findings = c?.backendFindings?.findings
  return useMemo(() => {
    const caseOptions: AnnotateLabelOption[] = (findings ?? []).map((f) => {
      const text = (f.description || f.finding_code).trim()
      return {
        value: `f:${f.finding_id}`,
        label: text.length > 60 ? `${text.slice(0, 57)}…` : text,
        group: 'case',
        choice: { findingId: f.finding_id },
      }
    })
    const newOptions: AnnotateLabelOption[] = catalog.map((row) => ({
      value: `c:${row.code}`,
      label: locale === 'en' ? row.en : row.tr,
      group: 'new',
      choice: { code: row.code },
      needsText: row.code === 'OTHER',
    }))
    return [...caseOptions, ...newOptions]
  }, [findings, catalog, locale])
}
