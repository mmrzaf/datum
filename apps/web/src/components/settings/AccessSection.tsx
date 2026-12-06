import type * as React from 'react'
import { toast } from 'sonner'
import { useRevokeToken, useTokens } from '../../lib/hooks'
import { formatDate } from '../../lib/utils'
import { Badge, Button } from '../ui'

import { CalendarFeedSection, TokenDialog } from './Security'

export function AccessSection(): React.ReactElement {
  const tokens = useTokens()
  const revoke = useRevokeToken()
  return (
    <div className="space-y-5">
      <section className="surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink">API tokens</h2>
          <TokenDialog />
        </div>
        <p className="mt-1 text-sm text-muted">
          For the command line or other apps. Tokens can read, or read and add notes. Only you,
          signed in, can approve or delete.
        </p>
        <div className="mt-4 divide-y divide-line rounded-lg border border-line">
          {tokens.isError ? (
            <p className="px-4 py-3 text-sm text-danger">
              Tokens couldn’t be loaded: {tokens.error.message}
            </p>
          ) : tokens.data?.length ? (
            tokens.data.map((token) => (
              <div
                key={token.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
              >
                <div>
                  <div className="text-sm font-medium text-ink">{token.name}</div>
                  <div className="text-xs text-muted">
                    {token.scopes.join(', ')} · created {formatDate(token.createdAt)}
                    {token.lastUsedAt ? ` · used ${formatDate(token.lastUsedAt)}` : ''}
                  </div>
                </div>
                {token.revokedAt ? (
                  <Badge tone="danger">revoked</Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      revoke.mutate(token.id, {
                        onSuccess: () => toast.success('Token revoked'),
                        onError: (error) => toast.error(error.message),
                      })
                    }
                  >
                    Revoke
                  </Button>
                )}
              </div>
            ))
          ) : (
            <p className="px-4 py-3 text-sm text-muted">No tokens yet.</p>
          )}
        </div>
      </section>
      <CalendarFeedSection />
    </div>
  )
}
