import { FileText, ScanLine } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'

export type LeftPane = 'images' | 'pdf'

/** Segmented switch above the workspace's left column: DICOM images or the live report PDF. */
export function LeftPaneTabs({ value, onChange }: { value: LeftPane; onChange: (v: LeftPane) => void }) {
  const { t } = useLocale()
  const tab = (id: LeftPane, icon: React.ReactNode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={value === id}
      onClick={() => onChange(id)}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
        value === id ? 'bg-white text-navy-900 shadow-sm' : 'text-slate-500 hover:text-navy-900'
      }`}
    >
      {icon}
      {label}
    </button>
  )
  return (
    <div role="tablist" className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
      {tab('images', <ScanLine className="h-3.5 w-3.5" aria-hidden />, t('pdfPreview.tabImages'))}
      {tab('pdf', <FileText className="h-3.5 w-3.5" aria-hidden />, t('pdfPreview.tabPdf'))}
    </div>
  )
}
