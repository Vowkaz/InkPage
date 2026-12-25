const PLAIN = ['image/png', 'image/jpeg', 'image/gif']

/** An image ready for a .docx, with its size on the page. Kinds that Word does not open everywhere become PNG. */
export async function prepare(file: File, room: number): Promise<{ file: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const [w, h] = [img.naturalWidth || 300, img.naturalHeight || 150]
    const scale = Math.min(1, room / w)
    const size = { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
    if (PLAIN.includes(file.type)) return { file, ...size }
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
    canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
    const png = await new Promise<Blob | null>(done => { canvas.toBlob(done, 'image/png') })
    if (!png) throw new Error()
    return { file: png, ...size }
  } finally { URL.revokeObjectURL(url) }
}
