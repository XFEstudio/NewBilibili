import type { Folder, Page } from './types'

/** Keep the implicit first folder on subsequent pages, even if no tab was clicked. */
export function resolveFolderId(folders: Folder[], selected: number) {
  return folders.find(folder => folder.id === selected)?.id ?? folders[0]?.id ?? 0
}

/** One notification per completed page. A fresh observer also checks short lists
 * that still fit in the scroll container without another scroll event. */
export function observePageEnd(marker: HTMLElement, load: () => void) {
  const root = marker.closest('main')
  if (!root) return
  let active = true
  const observer = new IntersectionObserver(entries => {
    if (!active || !entries.at(-1)?.isIntersecting || !marker.isConnected || marker.closest('[hidden]')) return
    stop()
    load()
  }, { root, rootMargin: '0px 0px 360px 0px' })
  function stop() {
    active = false
    observer.disconnect()
  }
  observer.observe(marker)
  return stop
}

/** Tracks only successful collection requests. Failed cursors are safe to retry. */
export class PageTrail {
  private seen = new Set<string>()
  private skipped = 0

  append<T>(cursor: string, rows: T[], page: Page<T>, key: (item: T) => string | number) {
    const items = [...new Map([...rows, ...page.items].map(item => [key(item), item])).values()]
    this.seen.add(cursor)
    const next = page.next && !this.seen.has(page.next) ? page.next : ''
    this.skipped = items.length > rows.length ? 0 : this.skipped + 1
    // A server may advance the cursor forever while returning the same cards.
    const stalled = !!next && this.skipped >= 4
    if (stalled) this.skipped = 0
    return {items, next, stalled}
  }
}
