import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { FileText, Trash2, UploadCloud } from 'lucide-react'
import { DOC_TYPE_CODE, type DocType } from '../../../shared/types'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { DOC_TYPES, type UploadFile } from './constants'

export function DocumentIntake({
  files,
  setFiles,
  onAddFiles,
}: {
  files: UploadFile[]
  setFiles: Dispatch<SetStateAction<UploadFile[]>>
  onAddFiles: (list: FileList | null) => void
}) {
  const { t } = useLocale()
  const [drag, setDrag] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          onAddFiles(e.dataTransfer.files)
        }}
        onClick={() => inputRef.current?.click()}
        // Reachable and usable from the keyboard, not only with a mouse (#287).
        role="button"
        tabIndex={0}
        aria-label={t('newCase.docPickAria')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            inputRef.current?.click()
          }
        }}
        className={`flex cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition ${
          drag ? 'border-teal-500 bg-teal-50' : 'border-slate-300 bg-slate-50/50 hover:border-teal-400 hover:bg-teal-50/40'
        }`}
      >
        <UploadCloud className="h-10 w-10 text-teal-600" />
        <p className="mt-3 font-medium text-navy-900">{t('newCase.docDrop')}</p>
        <p className="mt-1 text-xs text-slate-500">
          {t('newCase.docDropHint')}
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          tabIndex={-1}
          className="hidden"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            onAddFiles(e.target.files)
            e.target.value = '' // the same file can be picked again after removing it
          }}
        />
      </div>
      {files.length > 0 && (
        <ul className="mt-5 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {files.map((f) => (
            <li key={f.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
              <div className="flex flex-1 items-center gap-3">
                <div className="rounded-lg bg-rose-50 p-2 text-rose-600"><FileText className="h-5 w-5" /></div>
                <div>
                  <p className="text-sm font-medium text-navy-900">{f.name}</p>
                  <p className="text-xs text-slate-500">{f.size}</p>
                </div>
              </div>
              <select className="input sm:w-52" value={f.type} onChange={(e) => setFiles((fs) => fs.map((x) => (x.id === f.id ? { ...x, type: e.target.value as DocType } : x)))}>
                {DOC_TYPES.map((d) => <option key={d} value={d}>{t(`newCase.docTypes.${DOC_TYPE_CODE[d]}`)}</option>)}
              </select>
              <button type="button" aria-label={t('newCase.docRemove')} onClick={() => setFiles((fs) => fs.filter((x) => x.id !== f.id))} className="self-end rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600 sm:self-auto">
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
