import { Copy, Download, FileText } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useGenerateArticle } from '../../lib/hooks'
import { Button, FieldHint, Input, Label, Spinner, Textarea } from '../ui'

function fileSafe(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'about-me'
}

export function WritingSection(): React.ReactElement {
  const generate = useGenerateArticle()
  const [prompt, setPrompt] = React.useState('')
  const [title, setTitle] = React.useState('')
  const [save, setSave] = React.useState(false)

  const article = generate.data

  const copy = async () => {
    if (!article) return
    try {
      await navigator.clipboard.writeText(article.markdown)
      toast.success('Markdown copied')
    } catch {
      toast.error('The browser did not allow clipboard access')
    }
  }

  const download = () => {
    if (!article) return
    const blob = new Blob([article.markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${fileSafe(article.title)}.md`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <section className="surface p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-accent" />
          <h2 className="text-lg font-semibold text-ink">Write an article</h2>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Datum builds one bounded context from the accepted knowledge in this installation, then
          asks the configured model to write a Markdown article from it. The article is not added to
          your canonical knowledge unless you choose to save it as a source.
        </p>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!prompt.trim()) return
            generate.mutate(
              {
                prompt: prompt.trim(),
                ...(title.trim() ? { title: title.trim() } : {}),
                save,
              },
              {
                onSuccess: () => toast.success('Article written'),
                onError: (error) => toast.error(error.message),
              },
            )
          }}
        >
          <div>
            <Label htmlFor="writing-prompt">What should the article be?</Label>
            <Textarea
              id="writing-prompt"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="For example: Write an honest 1,200-word portrait of me for a new collaborator, focused on my work, values, projects and the direction I am trying to build."
              rows={4}
            />
            <FieldHint>
              The request controls the audience, tone and length. Facts come only from Datum.
            </FieldHint>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <Label htmlFor="writing-title">Title (optional)</Label>
              <Input
                id="writing-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="About me"
              />
            </div>
            <label className="flex h-8 items-center gap-2 text-sm text-ink-soft">
              <input
                type="checkbox"
                checked={save}
                onChange={(event) => setSave(event.target.checked)}
                className="h-4 w-4 rounded border-line"
              />
              Save as a source
            </label>
            <Button type="submit" disabled={!prompt.trim() || generate.isPending}>
              {generate.isPending ? <Spinner className="h-3.5 w-3.5" /> : null}
              Write article
            </Button>
          </div>
        </form>
        {generate.isPending ? (
          <p className="mt-3 text-xs text-muted">
            Reading the context and writing. This can take a minute with a long knowledge base.
          </p>
        ) : null}
      </section>

      {article ? (
        <section className="surface p-5 sm:p-6" aria-labelledby="written-article-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="written-article-heading" className="text-lg font-semibold text-ink">
                {article.title}
              </h2>
              <p className="mt-1 text-xs text-muted">
                {article.counts.entities} things · {article.counts.relations} connections ·{' '}
                {article.counts.claims} facts · {article.counts.sources} sources ·{' '}
                {article.counts.foundations} narratives
                {article.sourceId ? ' · saved as a source' : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => void copy()}>
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
              <Button size="sm" variant="ghost" onClick={download}>
                <Download className="h-3.5 w-3.5" />
                Download .md
              </Button>
            </div>
          </div>
          <pre className="mt-4 max-h-[36rem] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-panel-sunken p-4 font-sans text-sm leading-relaxed text-ink-soft">
            {article.markdown}
          </pre>
        </section>
      ) : null}
    </div>
  )
}
