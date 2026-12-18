/** Size on screen of an image that fills the free area without being cut or stretched. */
export function fitImage(
  image: { cols: number; rows: number },
  area: { width: number; height: number },
  rotationDeg = 0,
): { width: number; height: number } | null {
  if (!(image.cols > 0 && image.rows > 0 && area.width > 0 && area.height > 0)) return null
  // Turned a quarter, the image lies across: its width needs the height of the area.
  const across = Math.abs(rotationDeg) % 180 === 90
  const scale = across
    ? Math.min(area.width / image.rows, area.height / image.cols)
    : Math.min(area.width / image.cols, area.height / image.rows)
  return { width: Math.floor(image.cols * scale), height: Math.floor(image.rows * scale) }
}
