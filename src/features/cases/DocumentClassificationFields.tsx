import type { BackendAnatomicalRegion, BackendModality } from '../../shared/types'
import { useLocale } from '../../shared/shell/LocaleContext'
import { modalityLabel, regionLabel } from '../../shared/lib/displayClean'

export const DOCUMENT_REGIONS = ['BRAIN', 'CERVICAL', 'THORAX', 'THORACOLUMBAR', 'OTHER'] as const
export function DocumentClassificationFields({ modality, region, onModality, onRegion, disabled = false }: {
  modality: BackendModality; region: BackendAnatomicalRegion
  onModality: (value: BackendModality) => void; onRegion: (value: BackendAnatomicalRegion) => void; disabled?: boolean
}) {
  const { t, locale } = useLocale()
  return <div className="space-y-2">
    <div className="grid gap-3 sm:grid-cols-2">
      <label>{locale === 'tr' ? 'Çekim türü (isteğe bağlı)' : 'Modality (optional)'}
        <select className="input" value={modality} disabled={disabled} onChange={e => onModality(e.target.value as BackendModality)}>
          {(['OTHER', 'MR', 'CT', 'XR'] as const).map(m => <option key={m} value={m}>{modalityLabel(t, m)}</option>)}
        </select>
      </label>
      <label>{locale === 'tr' ? 'Bölge (isteğe bağlı)' : 'Region (optional)'}
        <select className="input" value={region} disabled={disabled} onChange={e => onRegion(e.target.value as BackendAnatomicalRegion)}>
          <option value="UNKNOWN">{regionLabel(t, 'UNKNOWN')}</option>
          {DOCUMENT_REGIONS.map(r => <option key={r} value={r}>{regionLabel(t, r)}</option>)}
        </select>
      </label>
    </div>
    {region === 'UNKNOWN' && <p className="text-xs text-amber-700">{locale === 'tr' ? 'Bölge seçilmezse kaynak filtresi çalışmaz.' : 'Without a region, sources cannot be filtered by region.'}</p>}
  </div>
}
