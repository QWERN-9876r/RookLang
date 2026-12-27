import styles from '../fonts.css?url'
import transitions from './page-transitions.css?url'
import { startReference } from './router.ts'

// Reference pages are static HTML. Keep the app styles ready for a visit to the guide.
for (const href of [styles, transitions]) {
  const link = document.createElement('link')

  link.rel = 'stylesheet'
  link.href = href
  document.head.append(link)
}

startReference()
