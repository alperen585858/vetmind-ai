import { createContext, useContext, type ComponentType, type ReactNode } from 'react'
import type { DicomFramePreview } from '../lib/dicomPreview'
import type {
  BackendCaseRecord,
  BackendDraftReport,
  BackendPatient,
  BackendReportComparison,
  DicomStudyMeta,
  Species,
  VetCase,
} from '../types'

/**
 * Parts of one feature that pages of another feature show (#351). A feature may not import
 * another feature; ``src/app/pageParts.tsx`` (the composition root) fills this registry and
 * pages read it with ``usePageParts()``. Props are typed here with shared types only, so the
 * app's registry is checked against them.
 */
export type PageParts = {
  // Dashboards
  AnalysisTasksBanner: ComponentType
  CareBoard: ComponentType
  PacsInboxCard: ComponentType
  PeerReviewQueueCard: ComponentType
  // Clinic and settings
  PeerReviewPolicyCard: ComponentType
  PeerDifferences: ComponentType<{ subject: string; count: number }>
  ClinicStaffCard: ComponentType
  PacsConnectionCard: ComponentType
  ReassignReviewer: ComponentType<{
    caseId: string
    currentId?: string | null
    onDone?: (record: BackendCaseRecord) => void
    compact?: boolean
  }>
  // Case pages
  CaseCareBanners: ComponentType<{ c: VetCase; onChanged: () => void }>
  PeerReviewPanel: ComponentType<{ c: VetCase; onChanged: () => void }>
  PriorStudiesPanel: ComponentType<{ caseId: string; canLink: boolean; onLinked?: () => void }>
  ComparisonSection: ComponentType<{
    caseId: string
    comparison: BackendReportComparison
    editable: boolean
    onSaved?: (draft: BackendDraftReport) => void
  }>
  // New case
  PatientPicker: ComponentType<{
    selected: BackendPatient | null
    onSelect: (patient: BackendPatient | null) => void
    typedName: string
    typedSpecies: Species
  }>
  SeriesExplorer: ComponentType<{
    files: File[]
    frames: DicomFramePreview[]
    study?: DicomStudyMeta | null
    activeSeriesKey?: string | null
    activeSopUid?: string | null
    onRemoveFile: (file: File) => void
    onClearAll?: () => void
    onSelectInstance?: (ref: { sopInstanceUid?: string; file?: File; seriesKey: string }) => void
    className?: string
  }>
}

const nothing = () => null

/** Without the app's registry (unit tests of one page) every part renders nothing. */
export const EMPTY_PAGE_PARTS: PageParts = {
  AnalysisTasksBanner: nothing,
  CareBoard: nothing,
  PacsInboxCard: nothing,
  PeerReviewQueueCard: nothing,
  PeerReviewPolicyCard: nothing,
  PeerDifferences: nothing,
  ClinicStaffCard: nothing,
  PacsConnectionCard: nothing,
  ReassignReviewer: nothing,
  CaseCareBanners: nothing,
  PeerReviewPanel: nothing,
  PriorStudiesPanel: nothing,
  ComparisonSection: nothing,
  PatientPicker: nothing,
  SeriesExplorer: nothing,
}

const Ctx = createContext<PageParts>(EMPTY_PAGE_PARTS)

export function PagePartsProvider({ parts, children }: { parts: PageParts; children: ReactNode }) {
  return <Ctx.Provider value={parts}>{children}</Ctx.Provider>
}

export function usePageParts(): PageParts {
  return useContext(Ctx)
}
