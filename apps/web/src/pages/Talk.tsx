import type { ConversationMessage, ConversationSayRequest } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { ArrowDown } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { ComingUp, ComingUpBar } from '../components/talk/ComingUp'
import { DatumMessage, OwnerMessage, Said, WritingMessage } from '../components/talk/Message'
import { TalkBox } from '../components/talk/TalkBox'
import { Button, Spinner } from '../components/ui'
import { api } from '../lib/api'
import { placeMessage, useConversation, useSession, useStatus } from '../lib/hooks'
import { useShell } from '../lib/shell'
import { useTalk } from '../lib/useTalk'
import { dayLabel, modelStatus } from '../lib/utils'

/** Within this distance of the end, new words keep the end in view. */
const NEAR_END = 160

const fromEnd = (): number =>
  document.documentElement.scrollHeight - window.innerHeight - window.scrollY

/** Keeps the latest words in view, unless the owner has scrolled up to read. */
function useFollowEnd(content: unknown): { away: boolean; toEnd: () => void } {
  const [away, setAway] = React.useState(false)
  const following = React.useRef(true)
  const toEnd = React.useCallback(() => {
    following.current = true
    window.scrollTo({ top: document.documentElement.scrollHeight })
  }, [])
  React.useEffect(() => {
    const onScroll = () => {
      following.current = fromEnd() < NEAR_END
      setAway(fromEnd() > window.innerHeight)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: it follows the content
  React.useLayoutEffect(() => {
    if (following.current) toEnd()
  }, [content, toEnd])
  return { away, toEnd }
}

function Welcome({ name }: { name: string | undefined }): React.ReactElement {
  return (
    <div className="max-w-lg py-6">
      <p className="text-xl font-semibold text-ink">{name ? `Hi ${name}.` : 'Hi.'}</p>
      <p className="mt-2 text-base leading-relaxed text-ink-soft">
        Tell me about your day, think out loud, or ask about anything you’ve told me before. What
        matters is kept, in your own words, so I can bring it up when it helps.
      </p>
    </div>
  )
}

export function TalkPage(): React.ReactElement {
  const shell = useShell()
  const session = useSession()
  const status = useStatus()
  const conversation = useConversation()
  const { live, say, again } = useTalk()
  const messages = React.useMemo(
    () => (conversation.data?.pages ?? []).toReversed().flatMap((page) => page.messages),
    [conversation.data],
  )
  const { away, toEnd } = useFollowEnd(
    `${messages.at(-1)?.id}:${messages.at(-1)?.note?.entry?.state}:${live?.text.length}:${live?.looking}:${live?.saying}`,
  )
  const model = modelStatus(status.data?.ai)
  const loaded = conversation.isSuccess
  // Being written for another window, or before this page was opened.
  const elsewhere = !live && messages.at(-1)?.state === 'writing'
  const busy = live !== null || elsewhere

  const speak = React.useCallback(
    (body: ConversationSayRequest) => {
      toEnd()
      return say(body)
    },
    [say, toEnd],
  )

  // Datum may speak first when the owner comes back. The server knows when that is.
  const opened = React.useRef(false)
  React.useEffect(() => {
    if (!loaded || !model.ready || opened.current) return
    opened.current = true
    void api
      .openConversation()
      .then(({ message }) => {
        if (message) placeMessage(message)
      })
      .catch(() => undefined)
  }, [loaded, model.ready])

  const stopId = live?.messageId ?? (elsewhere ? messages.at(-1)?.replyTo : null)
  const showEarlier = async () => {
    const before = fromEnd()
    await conversation.fetchNextPage()
    // The page grows above what is being read, which stays where it was.
    requestAnimationFrame(() =>
      window.scrollTo({
        top: document.documentElement.scrollHeight - window.innerHeight - before,
      }),
    )
  }

  const last = messages.at(-1)
  const canRetry = (message: ConversationMessage): boolean =>
    !busy &&
    message === last &&
    message.replyTo !== null &&
    !message.changes.length &&
    messages.at(-2)?.id === message.replyTo

  return (
    <div className="-mb-6 sm:-mb-9 lg:grid lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-14">
      <h1 className="sr-only">Talk</h1>
      <div className="flex min-h-[calc(100dvh-9.5rem-env(safe-area-inset-bottom))] min-w-0 flex-col sm:min-h-[calc(100dvh-5.75rem)]">
        <ComingUpBar />
        <div className="mx-auto w-full max-w-[44rem] flex-1">
          {conversation.hasNextPage ? (
            <div className="mb-6 text-center">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void showEarlier()}
                disabled={conversation.isFetchingNextPage}
              >
                {conversation.isFetchingNextPage ? <Spinner className="h-3.5 w-3.5" /> : null}
                Earlier
              </Button>
            </div>
          ) : null}
          {conversation.isLoading ? (
            <div className="space-y-5 py-2">
              {[0, 1, 2].map((index) => (
                <div key={index} className="shimmer h-14 rounded-2xl" />
              ))}
            </div>
          ) : null}
          {conversation.isError ? (
            <p className="py-6 text-sm text-danger">The conversation couldn’t be loaded.</p>
          ) : null}
          {loaded && !messages.length && !live ? (
            <Welcome name={session.data?.user?.displayName.split(' ')[0]} />
          ) : null}
          <ol className="space-y-5">
            {messages.map((message, index) => {
              const day = dayLabel(message.createdAt)
              const previous = messages[index - 1]
              const newDay = !previous || dayLabel(previous.createdAt) !== day
              // The reply being written here is drawn below, as it arrives.
              if (live && message.state === 'writing') return null
              if (live?.messageId && message.replyTo === live.messageId) return null
              return (
                <li key={message.id}>
                  {newDay ? (
                    <p className="mb-5 mt-2 text-center text-xs font-medium text-faint">{day}</p>
                  ) : null}
                  {message.role === 'owner' ? (
                    <OwnerMessage message={message} />
                  ) : message.state === 'writing' ? (
                    <WritingMessage text="" looking={null} changes={[]} />
                  ) : (
                    <DatumMessage
                      message={message}
                      onAgain={
                        canRetry(message)
                          ? () =>
                              void again(message.replyTo as string).catch((error: Error) =>
                                toast.error(error.message),
                              )
                          : null
                      }
                    />
                  )}
                </li>
              )
            })}
            {live?.saying ? (
              <li className="flex justify-end">
                <Said text={live.saying} />
              </li>
            ) : null}
            {live ? (
              <li>
                <WritingMessage text={live.text} looking={live.looking} changes={live.changes} />
              </li>
            ) : null}
          </ol>
        </div>
        <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 mx-auto w-full max-w-[44rem] bg-gradient-to-t from-canvas from-85% to-transparent pb-3 pt-6 sm:bottom-0 sm:pb-5">
          {away ? (
            <button
              type="button"
              onClick={toEnd}
              aria-label="Go to the latest"
              className="absolute -top-6 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-panel-raised text-muted shadow-md hover:text-ink"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          ) : null}
          {model.state === 'off' || model.state === 'offline' ? (
            <p className="mb-2 text-center text-xs text-muted">
              {model.state === 'off' ? 'No model is set up' : 'The model can’t be reached'}, so
              Datum can’t answer. What you write is kept.{' '}
              <Link
                to="/settings"
                search={{ section: 'model' }}
                className="text-accent hover:underline"
              >
                Settings
              </Link>
            </p>
          ) : null}
          <TalkBox
            topic={loaded ? shell.talkRequest : null}
            onClearTopic={shell.clearTalk}
            onSay={speak}
            busy={busy}
            onStop={
              stopId
                ? () =>
                    void api.stopReply(stopId).catch((error: Error) => toast.error(error.message))
                : null
            }
          />
        </div>
      </div>
      <aside className="hidden lg:block">
        <div className="sticky top-24">
          <ComingUp />
        </div>
      </aside>
    </div>
  )
}
