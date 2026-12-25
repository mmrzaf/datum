import type { ConversationEvent, ConversationSayRequest } from '@datum/contracts'
import * as React from 'react'
import { api, invalidateKnowledge, queryClient } from './api'
import { placeMessage, queryKeys } from './hooks'

/** The reply being written, as far as it has come. */
export interface LiveReply {
  /** What the owner just said, until the server has it. */
  saying: string | null
  /** The stored message being answered, once there is one. */
  messageId: string | null
  looking: string | null
  text: string
  changes: string[]
}

const QUIET: LiveReply = { saying: null, messageId: null, looking: null, text: '', changes: [] }

/** Says things and follows the replies. Leaving the page does not stop one being written. */
export function useTalk() {
  const [live, setLive] = React.useState<LiveReply | null>(null)

  const follow = React.useCallback(
    async (
      start: LiveReply,
      run: (onEvent: (event: ConversationEvent) => void) => Promise<void>,
    ): Promise<void> => {
      setLive(start)
      const update = (patch: (current: LiveReply) => LiveReply) =>
        setLive((current) => (current ? patch(current) : current))
      try {
        await run((event) => {
          if (event.type === 'said') {
            placeMessage(event.message)
            update((current) => ({ ...current, saying: null, messageId: event.message.id }))
          } else if (event.type === 'looking') {
            update((current) => ({ ...current, looking: event.label, text: '' }))
          } else if (event.type === 'text') {
            update((current) => ({ ...current, looking: null, text: current.text + event.delta }))
          } else if (event.type === 'change') {
            update((current) => ({ ...current, changes: [...current.changes, event.summary] }))
          } else {
            if (event.message) placeMessage(event.message)
            setLive(null)
            if (event.message?.changes.length) invalidateKnowledge()
          }
        })
      } finally {
        setLive(null)
        void queryClient.invalidateQueries({ queryKey: queryKeys.conversation })
      }
    },
    [],
  )

  /** Resolves once the words are stored; rejects when they never reached the server. */
  const say = React.useCallback(
    (body: ConversationSayRequest): Promise<void> =>
      new Promise((stored, unsent) => {
        // Once the words are stored a lost connection costs nothing: the reply arrives by itself.
        follow({ ...QUIET, saying: body.text }, (onEvent) =>
          api.say(body, {
            onEvent: (event) => {
              onEvent(event)
              if (event.type === 'said') stored()
            },
          }),
        ).then(stored, unsent)
      }),
    [follow],
  )

  const again = React.useCallback(
    (messageId: string) =>
      follow({ ...QUIET, messageId }, (onEvent) => api.answerAgain(messageId, { onEvent })),
    [follow],
  )

  return { live, say, again }
}
