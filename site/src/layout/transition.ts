/** Use the same transition for a new page and for a section in the current page. */
export function withViewTransition(update: () => void): void {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update()

    return
  }

  const transition = document.startViewTransition(update)

  void transition.ready.catch(() => {})
  void transition.finished.catch((error) => console.warn('the page transition failed:', error))
}
