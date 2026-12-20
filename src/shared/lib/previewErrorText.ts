/**
 * English text for the reasons ``dicomPreview.ts`` gives when a file has no picture (#44).
 * The reader has no locale, so its messages stay Turkish and only the display changes.
 */
const EN: [RegExp, string][] = [
  [/^Çok kareli sıkıştırılmış PixelData kare tablosu olmadan okunamıyor$/, 'Multi-frame compressed PixelData cannot be read without a frame table'],
  [/^RLE başlığı eksik$/, 'The RLE header is missing'],
  [/^RLE segment sayısı \((.+)\) görüntü yapısıyla uyuşmuyor$/, 'The number of RLE segments ($1) does not match the image layout'],
  [/^RLE segmenti beklenenden kısa \(eksik PixelData\)$/, 'An RLE segment is shorter than expected (incomplete PixelData)'],
  [/^RGB BitsAllocated=(.+) desteklenmiyor \(yalnız 8-bit\)$/, 'RGB BitsAllocated=$1 is not supported (8-bit only)'],
  [/^RGB PixelData eksik veya kısa$/, 'RGB PixelData is missing or too short'],
  [/^BitsAllocated=(.+) desteklenmiyor$/, 'BitsAllocated=$1 is not supported'],
  [/^PixelData eksik: (.+) bayt gerekirken (.+) bayt var \(dosya kesilmiş olabilir\)$/, 'PixelData is incomplete: $1 bytes needed, $2 bytes found (the file may be cut off)'],
  [/^PixelData etiketi yok$/, 'There is no PixelData tag'],
  [/^Çok kanallı görüntü desteklenmiyor \(samples=(.+)\)$/, 'Multi-channel images are not supported (samples=$1)'],
  [/^Desteklenmeyen transfer syntax \(sıkıştırılmış\): (.+)$/, 'Unsupported transfer syntax (compressed): $1'],
  [/^Desteklenmeyen transfer syntax \(deflate\): (.+)$/, 'Unsupported transfer syntax (deflate): $1'],
  [/^Rows\/Columns okunamadı \(metadata-only dosya olabilir\)\.$/, 'Rows/Columns could not be read (the file may hold metadata only).'],
  [/^Piksel decode başarısız$/, 'The pixels could not be decoded'],
  [/^DICOM parse başarısız$/, 'The DICOM file could not be parsed'],
]

export function previewErrorText(message: string, locale: string): string {
  if (locale !== 'en') return message
  const known = EN.find(([pattern]) => pattern.test(message))
  return known ? message.replace(known[0], known[1]) : message
}
