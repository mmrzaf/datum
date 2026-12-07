import { Download, Link2, Upload } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api, queryClient } from '../../lib/api'
import { Button, Input, Label, Spinner } from '../ui'
import { FoundationImportSection } from './FoundationImportSection'

export function DataSection(): React.ReactElement {
  const [exporting, setExporting] = React.useState(false)
  const [importing, setImporting] = React.useState(false)
  const [deduping, setDeduping] = React.useState(false)
  const [importPreview, setImportPreview] = React.useState<unknown>(null)
  const [importFile, setImportFile] = React.useState<File | null>(null)
  const [importConfirm, setImportConfirm] = React.useState('')

  const download = async () => {
    setExporting(true)
    try {
      const blob = await api.exportData()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `datum-export-${new Date().toISOString().slice(0, 10)}.zip`
      anchor.click()
      URL.revokeObjectURL(url)
      toast.success('Export downloaded')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  const dryRun = async (file: File) => {
    setImportFile(file)
    setImporting(true)
    setImportPreview(null)
    try {
      setImportPreview(await api.importData(file))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setImporting(false)
    }
  }

  const applyImport = async () => {
    if (!importFile || importConfirm !== 'REPLACE') return
    setImporting(true)
    try {
      const result = await api.importData(importFile, 'REPLACE')
      toast.success('Import applied. Rebuilding search…')
      setImportPreview(result)
      setImportConfirm('')
      setImportFile(null)
      await api.reindex()
      queryClient.clear()
      window.location.assign('/')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setImporting(false)
    }
  }

  const dedupeRelations = async () => {
    setDeduping(true)
    try {
      const report = await api.dedupeRelations()
      toast.success(
        report.mergedRelations
          ? `Merged ${report.mergedRelations} duplicate connection${report.mergedRelations === 1 ? '' : 's'}`
          : 'No duplicate connections found',
        {
          description: report.skippedGroups
            ? `${report.skippedGroups} group${report.skippedGroups === 1 ? '' : 's'} skipped because they carry properties.`
            : undefined,
        },
      )
      void queryClient.invalidateQueries()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDeduping(false)
    }
  }

  return (
    <>
      <section className="surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">Connections</h2>
          <Button
            size="sm"
            variant="secondary"
            disabled={deduping}
            onClick={() => void dedupeRelations()}
          >
            {deduping ? <Spinner className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
            Clean duplicates
          </Button>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Duplicate links with the same type, participants and validity are merged into one
          survivor. Their evidence is kept and the extra links are retracted, not deleted.
        </p>
      </section>
      <section className="surface mt-6 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">Export and import</h2>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void download()} disabled={exporting}>
              {exporting ? (
                <Spinner className="h-3.5 w-3.5" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Export
            </Button>
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line bg-panel-raised px-3 text-sm font-medium text-ink shadow-sm hover:bg-panel-sunken">
              <Upload className="h-3.5 w-3.5" />
              Import
              <input
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void dryRun(file)
                }}
              />
            </label>
          </div>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          The export is one ZIP with everything you’ve saved, including attachments. It leaves out
          logins and search indexes. Importing replaces what’s in this Datum, so check the preview
          first. Keep your own backups too, and try restoring one before you need it.
        </p>
        {importPreview ? (
          <div className="mt-4 rounded-lg border border-warning/30 bg-warning-soft p-4">
            <p className="text-sm font-medium text-warning">Import preview</p>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs text-ink-soft">
              {JSON.stringify(importPreview, null, 2)}
            </pre>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="w-44">
                <Label htmlFor="import-confirm">Type REPLACE to apply</Label>
                <Input
                  id="import-confirm"
                  value={importConfirm}
                  onChange={(event) => setImportConfirm(event.target.value)}
                />
              </div>
              <Button
                variant="danger"
                disabled={importConfirm !== 'REPLACE' || importing || !importFile}
                onClick={() => void applyImport()}
              >
                {importing ? <Spinner className="h-3.5 w-3.5" /> : null}
                Replace everything
              </Button>
            </div>
          </div>
        ) : null}
      </section>
      <div className="mt-6">
        <FoundationImportSection />
      </div>
    </>
  )
}
