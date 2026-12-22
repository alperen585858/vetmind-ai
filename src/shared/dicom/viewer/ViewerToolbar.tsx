import {
  ArrowDownRight,
  Brush,
  Columns2,
  Contrast,
  FlipHorizontal2,
  FlipVertical2,
  HeartPulse,
  ListOrdered,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Move,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  RotateCw,
  Ruler,
  Square,
  Triangle,
  ZoomIn,
} from 'lucide-react'
import { useLocale } from '../../shell/LocaleContext'
import { ToolButton, type Tool, type WindowPreset } from './viewerParts'

export function ViewerToolbar({
  tool,
  onTool,
  annotateEnabled,
  vhsEnabled,
  onSelectVhs,
  cordEnabled = false,
  paintEnabled = false,
  invert,
  onToggleInvert,
  onRotate,
  flipH,
  onToggleFlipH,
  flipV,
  onToggleFlipV,
  onReset,
  cine,
  onToggleCine,
  cineFps,
  onCineFps,
  compare,
  onToggleCompare,
  fullscreen,
  onToggleFullscreen,
  presets,
  onPreset,
  status,
  rail = false,
}: {
  tool: Tool
  onTool: (tool: Tool) => void
  annotateEnabled: boolean
  vhsEnabled: boolean
  onSelectVhs: () => void
  cordEnabled?: boolean
  paintEnabled?: boolean
  invert: boolean
  onToggleInvert: () => void
  onRotate: () => void
  flipH: boolean
  onToggleFlipH: () => void
  flipV: boolean
  onToggleFlipV: () => void
  onReset: () => void
  cine: boolean
  onToggleCine: () => void
  cineFps: number
  onCineFps: (fps: number) => void
  compare: boolean
  onToggleCompare: () => void
  fullscreen: boolean
  onToggleFullscreen: () => void
  presets: WindowPreset[]
  onPreset: (id: string) => void
  status: string
  /** Reading room: one column of tools left of the image. */
  rail?: boolean
}) {
  const { t } = useLocale()
  const sep = rail ? <div className="mx-auto my-1 h-px w-8 bg-white/10" aria-hidden /> : <div className="mx-1 hidden h-4 w-px bg-white/10 sm:block" aria-hidden />
  // Less-used tools live in one menu so the bar shows only what a radiologist reaches for.
  const moreActive = invert || cine || compare || flipH || flipV || tool === 'angle' || tool === 'roi'
  const preset = (
      <label className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-400">
        <span>{t('viewer.preset')}</span>
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) onPreset(e.target.value)
            e.target.value = ''
          }}
          className="rounded-md border border-white/10 bg-black/40 px-1.5 py-0.5 text-[11px] text-slate-200"
        >
          <option value="">—</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {t(p.labelKey)}
            </option>
          ))}
        </select>
      </label>
  )
  return (
    <div
      className={
        rail
          ? 'flex w-[76px] shrink-0 flex-col items-stretch gap-0.5 border-r border-white/10 bg-[#0b1727] px-1.5 py-2'
          : 'flex flex-wrap items-center gap-0.5 border-b border-white/10 bg-[#0b1727] px-2 py-1.5'
      }
    >
      <ToolButton rail={rail} active={tool === 'wwwl'} title={`${t('viewer.wl')} (W)`} onClick={() => onTool('wwwl')}>
        <Contrast className="h-3.5 w-3.5" /> {t(rail ? 'viewer.wlShort' : 'viewer.wl')}
      </ToolButton>
      <ToolButton rail={rail} active={tool === 'pan'} title={`${t('viewer.pan')} (P)`} onClick={() => onTool('pan')}>
        <Move className="h-3.5 w-3.5" /> {t('viewer.pan')}
      </ToolButton>
      <ToolButton rail={rail} active={tool === 'zoom'} title={`${t('viewer.zoom')} (Z)`} onClick={() => onTool('zoom')}>
        <ZoomIn className="h-3.5 w-3.5" /> {t('viewer.zoom')}
      </ToolButton>
      <ToolButton rail={rail} active={tool === 'measure'} title={`${t('viewer.measure')} (M)`} onClick={() => onTool('measure')}>
        <Ruler className="h-3.5 w-3.5" /> {t('viewer.measure')}
      </ToolButton>
      {annotateEnabled || vhsEnabled || cordEnabled || paintEnabled ? sep : null}
      {annotateEnabled ? (
        <ToolButton rail={rail} active={tool === 'annotate'} title={`${t('viewer.bbox')} (B)`} onClick={() => onTool('annotate')}>
          <PenLine className="h-3.5 w-3.5" /> {t('viewer.annotate')}
        </ToolButton>
      ) : null}
      {paintEnabled ? (
        <ToolButton rail={rail} active={tool === 'paint'} title={`${t('lesions.toolTitle')} (V)`} onClick={() => onTool('paint')}>
          <Brush className="h-3.5 w-3.5" /> {t('lesions.toolShort')}
        </ToolButton>
      ) : null}
      {vhsEnabled ? (
        <ToolButton rail={rail} active={tool === 'vhs'} title={`${t('vhs.toolTitle')} (H)`} onClick={onSelectVhs}>
          <HeartPulse className="h-3.5 w-3.5" /> VHS
        </ToolButton>
      ) : null}
      {cordEnabled ? (
        <ToolButton rail={rail} active={tool === 'levels'} title={`${t('levels.toolTitle')} (K)`} onClick={() => onTool('levels')}>
          <ListOrdered className="h-3.5 w-3.5" /> {t('levels.toolShort')}
        </ToolButton>
      ) : null}
      {cordEnabled ? (
        <ToolButton rail={rail} active={tool === 'cord'} title={`${t('cord.toolTitle')} (L)`} onClick={() => onTool('cord')}>
          <Ruler className="h-3.5 w-3.5" /> {t('cord.toolShort')}
        </ToolButton>
      ) : null}
      {cordEnabled ? (
        <ToolButton rail={rail} active={tool === 'arrows'} title={`${t('arrows.toolTitle')} (Y)`} onClick={() => onTool('arrows')}>
          <ArrowDownRight className="h-3.5 w-3.5" /> {t('arrows.toolShort')}
        </ToolButton>
      ) : null}
      {sep}
      <ToolButton rail={rail} title={`${t('viewer.reset')} (R)`} onClick={onReset}>
        <RotateCcw className="h-3.5 w-3.5" /> {t('viewer.reset')}
      </ToolButton>
      <details className="relative">
        <summary
          className={`cursor-pointer list-none items-center rounded-md text-[11px] font-medium marker:hidden ${
            rail ? 'flex flex-col justify-center gap-0.5 px-0.5 py-1.5 text-center leading-tight [&>svg]:h-[18px] [&>svg]:w-[18px]' : 'inline-flex gap-1 px-2 py-1'
          } ${
            moreActive ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white'
          }`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" /> {t('viewer.more')}
        </summary>
        <div className={`absolute z-30 grid w-56 gap-0.5 rounded-lg bg-[#0b1727] p-1.5 shadow-xl ring-1 ring-white/15 ${rail ? 'bottom-0 left-full ml-2' : 'left-0 top-full mt-1'}`}>
          <ToolButton active={tool === 'angle'} title={`${t('viewer.angle')} (A)`} onClick={() => onTool('angle')}>
            <Triangle className="h-3.5 w-3.5" /> {t('viewer.angle')}
          </ToolButton>
          <ToolButton active={tool === 'roi'} title={`${t('viewer.roi')} (O)`} onClick={() => onTool('roi')}>
            <Square className="h-3.5 w-3.5" /> {t('viewer.roi')}
          </ToolButton>
          <ToolButton active={invert} title={`${t('viewer.invert')} (I)`} onClick={onToggleInvert}>
            <Contrast className="h-3.5 w-3.5" /> {t('viewer.invert')}
          </ToolButton>
          <ToolButton title={t('viewer.rotate')} onClick={onRotate}>
            <RotateCw className="h-3.5 w-3.5" /> {t('viewer.rotate')}
          </ToolButton>
          <ToolButton active={flipH} title={t('viewer.flipH')} onClick={onToggleFlipH}>
            <FlipHorizontal2 className="h-3.5 w-3.5" /> {t('viewer.flipH')}
          </ToolButton>
          <ToolButton active={flipV} title={t('viewer.flipV')} onClick={onToggleFlipV}>
            <FlipVertical2 className="h-3.5 w-3.5" /> {t('viewer.flipV')}
          </ToolButton>
          <ToolButton active={cine} title={`${t('viewer.cine')} (Space)`} onClick={onToggleCine}>
            {cine ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />} {t('viewer.cine')}
          </ToolButton>
          {cine && (
            <label className="flex items-center gap-1 px-2 text-[10px] text-slate-400">
              {t('viewer.cineSpeed')}
              <input
                type="number"
                min={1}
                max={30}
                value={cineFps}
                onChange={(e) => onCineFps(Math.max(1, Math.min(30, Number(e.target.value) || 8)))}
                className="w-12 rounded border border-white/10 bg-black/40 px-1 py-0.5 text-white"
              />
            </label>
          )}
          <ToolButton active={compare} title={`${t('viewer.compare')} (C)`} onClick={onToggleCompare}>
            <Columns2 className="h-3.5 w-3.5" /> {t('viewer.compare')}
          </ToolButton>
          {rail ? preset : null}
        </div>
      </details>
      {rail ? null : preset}
      <ToolButton rail={rail} title={`${t('viewer.fullscreen')} (F)`} onClick={onToggleFullscreen}>
        {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        {rail ? t('viewer.fullscreen') : null}
      </ToolButton>
      {status && !rail ? <span className="ml-auto max-w-[50%] truncate text-[10px] tabular-nums text-slate-400">{status}</span> : null}
    </div>
  )
}
