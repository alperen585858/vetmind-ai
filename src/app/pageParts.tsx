import { lazy, Suspense, type ComponentType } from 'react'
import type { PageParts } from '../shared/shell/PageParts'

/**
 * A part loaded with the page that shows it, not with the app's entry bundle (#344): each
 * import below is its own chunk. Until it arrives the part renders nothing.
 */
function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  // lazy() widens the props to PropsWithRef; the parts take no ref.
  const Lazy = lazy(() => load().then((Component) => ({ default: Component }))) as unknown as ComponentType<P>
  function Part(props: P) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    )
  }
  return Part
}

/** Composition root for parts one feature's pages show from another (#351). */
export const PAGE_PARTS: PageParts = {
  AnalysisTasksBanner: lazyPart(() => import('../features/analysis/AnalysisTaskWidgets').then((m) => m.AnalysisTasksBanner)),
  CareBoard: lazyPart(() => import('../features/care/CareBoard').then((m) => m.CareBoard)),
  PacsInboxCard: lazyPart(() => import('../features/pacs/PacsInboxCard').then((m) => m.PacsInboxCard)),
  PeerReviewQueueCard: lazyPart(() => import('../features/peerReview/PeerReviewWidgets').then((m) => m.PeerReviewQueueCard)),
  PeerReviewPolicyCard: lazyPart(() => import('../features/peerReview/PeerReviewWidgets').then((m) => m.PeerReviewPolicyCard)),
  PeerDifferences: lazyPart(() => import('../features/peerReview/PeerReviewWidgets').then((m) => m.PeerDifferences)),
  ClinicStaffCard: lazyPart(() => import('../features/admin/ClinicStaffCard').then((m) => m.ClinicStaffCard)),
  PacsConnectionCard: lazyPart(() => import('../features/pacs/PacsConnectionCard').then((m) => m.PacsConnectionCard)),
  ReassignReviewer: lazyPart(() => import('../features/cases/ReassignReviewer').then((m) => m.ReassignReviewer)),
  CaseCareBanners: lazyPart(() => import('../features/care/CaseCareBanners').then((m) => m.CaseCareBanners)),
  PeerReviewPanel: lazyPart(() => import('../features/peerReview/PeerReviewPanel').then((m) => m.PeerReviewPanel)),
  PriorStudiesPanel: lazyPart(() => import('../features/patients/PriorStudiesPanel').then((m) => m.PriorStudiesPanel)),
  ComparisonSection: lazyPart(() => import('../features/patients/ComparisonSection').then((m) => m.ComparisonSection)),
  PatientPicker: lazyPart(() => import('../features/patients/PatientPicker').then((m) => m.PatientPicker)),
  SeriesExplorer: lazyPart(() => import('../features/dicom/SeriesExplorer').then((m) => m.SeriesExplorer)),
}
