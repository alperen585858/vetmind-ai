import type { AiModules } from '../api/aiModules'

export type AiSupport = 'supported' | 'unsupported' | 'undecided'

/**
 * Whether the AI writes a draft for this study. An empty field is not known yet; one known field
 * that fits no module already decides. Null: no limit, or the server's list has not arrived.
 */
export function aiSupport(
  scope: AiModules | null,
  study: { species: string; region: string; modality: string },
): AiSupport | null {
  if (!scope?.limited) return null
  const fits = scope.modules.filter(
    (m) =>
      (!study.species || study.species === m.species) &&
      (!study.region || study.region === m.region) &&
      (!study.modality || study.modality === m.modality),
  )
  if (!fits.length) return 'unsupported'
  return study.species && study.region && study.modality ? 'supported' : 'undecided'
}
