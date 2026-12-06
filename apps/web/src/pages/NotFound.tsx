import { Link } from '@tanstack/react-router'
import { DatumMark } from '../components/layout/AppShell'

export function NotFoundPage(): React.ReactElement {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-6 text-center">
      <DatumMark className="h-12 w-12 text-accent" />
      <div className="eyebrow mt-6">404</div>
      <h1 className="display mt-2 text-[32px] text-ink">This page is not in the record.</h1>
      <p className="mt-2 max-w-sm text-[13px] text-muted">
        The address may have changed, or the object may have been deleted.
      </p>
      <Link to="/" className="mt-6 text-[12.5px] text-brass hover:underline">
        Return to the desk
      </Link>
    </div>
  )
}
