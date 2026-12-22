import { ChevronDown, ImageOff, Keyboard } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { DicomViewer } from '../../../shared/dicom/DicomViewer'
import type { DicomFramePreview } from '../../../shared/lib/dicomPreview'
import type { VhsResult } from '../../../shared/lib/vhs'
import type { SliceMark } from '../../../shared/lib/sliceMarks'
import type { ComponentProps } from 'react'

type ViewerProps = ComponentProps<typeof DicomViewer>

/** Left column of the workspace: overlay toggle, DICOM viewer, shortcut help (or "no images"). */
export function WorkspaceViewer({
  totalFiles = 0, loadedFiles = 0, hasMore = false, loadMore,
  error,
  frames,
  loadingFrames,
  overlaysVisible,
  onToggleOverlays,
  overlays,
  focusSopUid,
  focusFrameIndex,
  focusRequestId,
  onActiveFrameChange,
  vhsEnabled,
  vhsSpecies,
  onVhsCommit,
  cordEnabled = false,
  onCordCommit,
  onDistanceCommit,
  onLevelMapAdd,
  cropGetterRef,
  footer,
  annotateEnabled,
  annotateLabelOptions,
  selectedEvidenceId,
  onAnnotateCommit,
  fill = false,
  sliceMarks,
  flashKey = 0,
  marks,
  markAuthor,
  onMarkFinish,
  lesions,
  lesionsLocked,
  viewStore,
}: {
  totalFiles?: number
  loadedFiles?: number
  hasMore?: boolean
  loadMore?: () => void
  error: string | null
  frames: DicomFramePreview[]
  loadingFrames: boolean
  overlaysVisible: boolean
  onToggleOverlays: () => void
  overlays: NonNullable<ViewerProps['overlays']>
  focusSopUid: string | null | undefined
  focusFrameIndex?: number | null
  focusRequestId: number
  onActiveFrameChange: (frame: DicomFramePreview) => void
  vhsEnabled: boolean
  vhsSpecies: ViewerProps['vhsSpecies']
  onVhsCommit?: (r: VhsResult) => void
  cordEnabled?: boolean
  onCordCommit?: ViewerProps['onCordCommit']
  onDistanceCommit?: ViewerProps['onDistanceCommit']
  onLevelMapAdd?: ViewerProps['onLevelMapAdd']
  cropGetterRef?: ViewerProps['cropGetterRef']
  footer?: React.ReactNode
  annotateEnabled: boolean
  annotateLabelOptions: ViewerProps['annotateLabelOptions']
  selectedEvidenceId: string | null
  onAnnotateCommit: ViewerProps['onAnnotateCommit']
  /** Reading room: fill the column height; tips move into a hover hint. */
  fill?: boolean
  sliceMarks?: SliceMark[]
  /** Changes when a report chip asks for a slice: the viewer frame glows once. */
  flashKey?: number
  marks?: ViewerProps['marks']
  markAuthor?: ViewerProps['markAuthor']
  onMarkFinish?: ViewerProps['onMarkFinish']
  lesions?: ViewerProps['lesions']
  lesionsLocked?: ViewerProps['lesionsLocked']
  viewStore?: ViewerProps['viewStore']
}) {
  const { t } = useLocale()
  const overlaySwitch = (
    <label className={`inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs ${fill ? 'text-slate-300' : 'text-slate-600'}`}>
      <input
        type="checkbox"
        className="h-3.5 w-3.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
        checked={overlaysVisible}
        onChange={onToggleOverlays}
      />
      {t('review.overlayToggle')}
    </label>
  )
  return (
    <div className={fill ? 'flex h-full flex-col bg-[#0b1727]' : 'min-h-[420px] space-y-3 xl:min-h-[560px]'}>
      {totalFiles > 0 && (!fill || hasMore) && <div className={`flex items-center gap-3 text-sm ${fill ? 'px-3 py-1.5 text-slate-200' : ''}`}>
        <span>{t('dicom.loadedFiles', { loaded: loadedFiles, total: totalFiles })}</span>
        {hasMore && <button type="button" disabled={loadingFrames} onClick={loadMore} className="rounded border px-3 py-1 disabled:opacity-50">{t('dicom.loadMore')}</button>}
      </div>}
      {error && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="alert">
          {error}
        </p>
      )}
      {!loadingFrames && frames.length === 0 ? (
        <div className={`flex flex-col items-center justify-center gap-3 rounded-2xl bg-gradient-to-b from-slate-900 to-[#102a43] px-6 text-center ${fill ? 'h-full' : 'min-h-[420px] xl:min-h-[560px]'}`}>
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 text-slate-300 ring-1 ring-white/15">
            <ImageOff className="h-7 w-7" aria-hidden />
          </span>
          <p className="font-display text-base font-semibold text-white">{t('review.workspace.noImagesTitle')}</p>
          <p className="max-w-xs text-sm text-slate-400">{t('review.workspace.noImagesText')}</p>
        </div>
      ) : (
        <>
          {fill ? null : overlaySwitch}
          <div className={`relative ${fill ? 'min-h-0 flex-1' : ''}`}>
          {flashKey ? <span key={flashKey} className="vm-viewer-flash pointer-events-none absolute inset-0 z-20 rounded-xl" aria-hidden /> : null}
          <DicomViewer
            frames={frames}
            loading={loadingFrames}
            className={fill ? '' : 'min-h-[420px] xl:min-h-[560px]'}
            fill={fill}
            sliceMarks={sliceMarks}
            focusSopUid={focusSopUid}
            focusFrameIndex={focusFrameIndex}
            focusRequestId={focusRequestId}
            overlays={overlays}
            onActiveFrameChange={onActiveFrameChange}
            vhsEnabled={vhsEnabled}
            vhsSpecies={vhsSpecies}
            onVhsCommit={onVhsCommit}
            cordEnabled={cordEnabled}
            onCordCommit={onCordCommit}
            onDistanceCommit={onDistanceCommit}
            onLevelMapAdd={onLevelMapAdd}
            cropGetterRef={cropGetterRef}
            annotateEnabled={annotateEnabled}
            annotateLabelOptions={annotateLabelOptions}
            selectedEvidenceId={selectedEvidenceId}
            onAnnotateCommit={onAnnotateCommit}
            marks={marks}
            markAuthor={markAuthor}
            onMarkFinish={onMarkFinish}
            lesions={lesions}
            lesionsLocked={lesionsLocked}
            footerStart={
              fill ? (
                <>
                  {overlaySwitch}
                  <span role="img" title={t('review.workspace.shortcutsHelp')} aria-label={t('review.workspace.shortcutsHelp')}>
                    <Keyboard className="h-4 w-4 text-slate-400" aria-hidden />
                  </span>
                </>
              ) : undefined
            }
            viewStore={viewStore}
          />
          </div>
          {fill ? null : (
          <details className="group text-[11px] text-slate-500">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 py-1 font-semibold text-slate-600 marker:hidden hover:bg-slate-100">
              <Keyboard className="h-3.5 w-3.5" aria-hidden />
              {t('review.workspace.shortcutsTitle')}
              <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <p className="mt-1 px-1.5 leading-relaxed">{t('review.workspace.shortcutsHelp')}</p>
          </details>
          )}
          {footer}
        </>
      )}
    </div>
  )
}
