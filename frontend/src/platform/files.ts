import { isNativeApp } from './native'

export interface SaveFileRequest {
  filename: string
  mimeType: string
  content: string | Blob
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.readAsDataURL(blob)
  })
}

/**
 * Saves a generated file. The browser downloads it. Native apps have no downloads folder, so the
 * file is written to the cache and handed to the system share sheet (Save to Files, Drive, Mail).
 */
export async function saveFile({ filename, mimeType, content }: SaveFileRequest): Promise<void> {
  if (!isNativeApp()) {
    const blob = typeof content === 'string' ? new Blob([content], { type: mimeType }) : content
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(objectUrl)
    return
  }

  const { Directory, Encoding, Filesystem } = await import('@capacitor/filesystem')
  const { Share } = await import('@capacitor/share')
  const written =
    typeof content === 'string'
      ? await Filesystem.writeFile({
          path: filename,
          data: content,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
          recursive: true,
        })
      : await Filesystem.writeFile({
          path: filename,
          data: await blobToBase64(content),
          directory: Directory.Cache,
          recursive: true,
        })
  await Share.share({ title: filename, files: [written.uri] })
}
