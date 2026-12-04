import { isNativeApp } from './native'

const WEB_OPEN_FEATURES = 'noopener,noreferrer'

/**
 * Opens an absolute http(s) URL outside the app: in the system browser on native (Safari View or
 * Chrome Custom Tabs), and in a new tab on the web.
 */
export async function openExternal(url: string): Promise<void> {
  if (isNativeApp()) {
    const { Browser } = await import('@capacitor/browser')
    await Browser.open({ url })
    return
  }
  window.open(url, '_blank', WEB_OPEN_FEATURES)
}

function isExternalAnchor(anchor: HTMLAnchorElement): boolean {
  return anchor.target === '_blank' && /^https?:$/.test(new URL(anchor.href).protocol)
}

/**
 * On native, a WebView cannot open `target="_blank"` links, so this routes them to openExternal.
 * Every existing link keeps its markup. Does nothing on the web.
 */
export function installNativeLinkHandling(): void {
  if (!isNativeApp()) return
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    const target = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(target instanceof HTMLAnchorElement) || !isExternalAnchor(target)) return
    event.preventDefault()
    void openExternal(target.href)
  })
}
