import { Link } from '@tanstack/react-router'
import { DatumMark } from '../components/layout/AppShell'

export function NotFoundPage(): React.ReactElement {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-6 text-center">
      <DatumMark className="h-12 w-12 text-accent" />
      <div className="section-title mt-6">404</div>
      <h1 className="mt-2 text-3xl text-ink">Page not found</h1>
      <p className="mt-2 max-w-sm text-sm text-muted">
        The link may be old, or the item may have been deleted.
      </p>
      <Link to="/" className="mt-6 text-sm text-accent hover:underline">
        Go home
      </Link>
    </div>
  )
}
