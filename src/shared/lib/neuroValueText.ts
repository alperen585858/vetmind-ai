/**
 * English display text for neurological exam values and the onset / course of the complaint (#44). The stored values stay Turkish
 * (they are data: triage, localisation and the backend read them); only the label changes.
 */
const NEURO_VALUE_EN: Record<string, string> = {
  Uyanık: 'Alert',
  Depresif: 'Depressed',
  Stupor: 'Stupor',
  Koma: 'Coma',
  Değerlendirilmedi: 'Not evaluated',
  Girilmedi: 'Not entered',
  Normal: 'Normal',
  Ataksi: 'Ataxia',
  Parezi: 'Paresis',
  Pleji: 'Plegia',
  Azalmış: 'Reduced',
  Artmış: 'Increased',
  Yok: 'Absent',
  Var: 'Present',
  'Bulgu var': 'Abnormal',
  Servikal: 'Cervical',
  Torakolomber: 'Thoracolumbar',
  Lumbosakral: 'Lumbosacral',
  'Sol ön': 'Left fore',
  'Sağ ön': 'Right fore',
  'Sol arka': 'Left hind',
  'Sağ arka': 'Right hind',
  'Baş eğikliği': 'Head tilt',
  Nistagmus: 'Nystagmus',
  Anizokori: 'Anisocoria',
  'Fasiyal paralizi': 'Facial paralysis',
  'Tehdit refleksi kaybı': 'Absent menace response',
  Akut: 'Acute',
  Kronik: 'Chronic',
  Progresif: 'Progressive',
  Stabil: 'Stable',
  İyileşen: 'Improving',
}

export function neuroValueText(value: string, locale: string): string {
  return locale === 'en' ? (NEURO_VALUE_EN[value] ?? value) : value
}
