'use client'

// Presets → Uploaded workflows. A user's own ComfyUI workflow JSON is prepared
// on Modal (its custom nodes and models are installed onto the volume, and a
// UI-format workflow is converted to API format). The backend saves it next
// to the installed presets, so it is listed here and in the ComfyGen block's
// workflow picker. Prepares are followed through the backend's job list, so
// one started earlier, or from the ComfyGen block, shows up here too.

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2Icon, UploadIcon } from 'lucide-react'
import { toast } from 'sonner'

import { AlertPanel } from '@/components/alert-panel'
import { EmptyState } from '@/components/empty-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  cancelPrepare,
  dismissPrepare,
  listPrepareJobs,
  startPrepare,
  summarizePrepare,
  workflowFormat,
  type PrepareJob,
} from '@/lib/comfy-gen-prepare'
import { pickFiles } from '@/lib/file-picker'
import { formatElapsedSeconds, formatRelativeTime } from '@/lib/format-time'
import { uninstallPreset, type InstalledPresetSummary } from '@/lib/settings/client'

const DEFAULT_POLL_MS = 2000

type ChosenFile = { fileName: string; workflow: unknown; format: 'ui' | 'api' }

export type UploadedWorkflowsProps = {
  /** Installed rows whose source is 'uploaded'. */
  workflows: InstalledPresetSummary[]
  status: 'loading' | 'ready' | 'error'
  loadError: string | null
  /** Reload the installed list (after a save or a removal). */
  onReload: () => Promise<void> | void
  pollMs?: number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function uploadedName(row: InstalledPresetSummary): string {
  return row.workflows[0]?.name || row.preset_id
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** "2 models are missing", "1 node type is missing", or null when nothing is. */
function missingText(models: number, nodeTypes: number): string | null {
  const parts: string[] = []
  if (models > 0) parts.push(plural(models, 'model'))
  if (nodeTypes > 0) parts.push(plural(nodeTypes, 'node type'))
  if (parts.length === 0) return null
  return `${parts.join(' and ')} ${models + nodeTypes === 1 ? 'is' : 'are'} missing`
}

function jobMissingText(job: PrepareJob): string | null {
  return missingText(job.result?.missing_models.length ?? 0, job.result?.missing_node_types.length ?? 0)
}

/** Prepare can only fetch models the workflow links to; the rest are added by hand. */
function DownloadModelsHint() {
  return (
    <p className="text-xs text-muted-foreground">
      The workflow has no download links for these. Add each one in{' '}
      <Link href="/models" className="text-link underline-offset-2 hover:underline">Models</Link>
      {' '}(Download → paste its link) under this exact file name.
    </p>
  )
}

export function UploadedWorkflows({ workflows, status, loadError, onReload, pollMs = DEFAULT_POLL_MS }: UploadedWorkflowsProps) {
  const [jobs, setJobs] = useState<PrepareJob[]>([])
  const [chosen, setChosen] = useState<ChosenFile | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<InstalledPresetSummary | null>(null)
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set())
  // Bumped to (re)start polling after a prepare starts or is cancelled.
  const [pollRound, setPollRound] = useState(0)
  // Files prepared from this page, by prepare id, so a failure can be retried.
  const [submitted, setSubmitted] = useState<Readonly<Record<string, ChosenFile>>>({})
  // Prepares whose save was already handled; null until the first load, so
  // ones that finished before the page opened don't toast again.
  const handledSaves = useRef<Set<string> | null>(null)
  const onReloadRef = useRef(onReload)
  useEffect(() => { onReloadRef.current = onReload }, [onReload])

  const loadJobs = useCallback(async (): Promise<PrepareJob[] | null> => {
    let named: PrepareJob[]
    try {
      named = (await listPrepareJobs()).filter((job) => job.name)
    } catch {
      // Older backends have no job list; uploads still work from this page.
      return null
    }
    setJobs(named)
    const saved = named.filter((job) => job.state === 'done' && job.saved_preset_id)
    if (handledSaves.current === null) {
      handledSaves.current = new Set(saved.map((job) => job.prepare_id))
      return named
    }
    const fresh = saved.filter((job) => !handledSaves.current?.has(job.prepare_id))
    if (fresh.length > 0) {
      for (const job of fresh) {
        handledSaves.current.add(job.prepare_id)
        const missing = jobMissingText(job)
        if (missing) toast.warning(`${job.name} was saved, but ${missing}`)
        else toast.success(`${job.name} is ready in the ComfyGen workflow list`)
      }
      await onReloadRef.current()
    }
    return named
  }, [])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      const list = await loadJobs()
      if (stopped) return
      if (list?.some((job) => job.state === 'running')) timer = setTimeout(tick, pollMs)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [loadJobs, pollMs, pollRound])

  const chooseFile = useCallback(async () => {
    setFileError(null)
    setStartError(null)
    const files = await pickFiles({
      slug: 'presets:upload-workflow',
      accept: '.json,application/json',
      description: 'ComfyUI workflow JSON',
    })
    const file = files?.[0]
    if (!file) return
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      setFileError(`${file.name} is not valid JSON.`)
      return
    }
    const format = workflowFormat(parsed)
    if (!format) {
      setFileError(`${file.name} is not a ComfyUI workflow. Save the workflow from ComfyUI and upload that file.`)
      return
    }
    setChosen({ fileName: file.name, workflow: parsed, format })
  }, [])

  const prepareFile = useCallback(async (file: ChosenFile, replacesPrepareId?: string) => {
    setStartError(null)
    setActionError(null)
    setStarting(true)
    try {
      // An empty endpoint id makes the backend use the ComfyGen endpoint in Settings.
      const started = await startPrepare(file.workflow, '', undefined, { name: file.fileName })
      setSubmitted((prev) => ({ ...prev, [started.prepare_id]: file }))
      if (replacesPrepareId) {
        dismissPrepare(replacesPrepareId).catch(() => {})
      }
      setChosen(null)
      setJobs((prev) => [
        { ...started, result: null },
        ...prev.filter((job) => job.prepare_id !== replacesPrepareId && job.prepare_id !== started.prepare_id),
      ])
      setPollRound((round) => round + 1)
    } catch (err) {
      setStartError(errorText(err))
    } finally {
      setStarting(false)
    }
  }, [])

  const cancelJob = useCallback(async (job: PrepareJob) => {
    setActionError(null)
    try {
      await cancelPrepare(job.prepare_id)
    } catch (err) {
      setActionError(`Couldn’t cancel ${job.name}: ${errorText(err)}`)
    }
    setPollRound((round) => round + 1)
  }, [])

  const dismissJob = useCallback(async (job: PrepareJob) => {
    setActionError(null)
    try {
      await dismissPrepare(job.prepare_id)
      setJobs((prev) => prev.filter((other) => other.prepare_id !== job.prepare_id))
    } catch (err) {
      setActionError(errorText(err))
    }
  }, [])

  const confirmRemove = useCallback(async () => {
    const target = removeTarget
    if (!target) return
    setRemoveTarget(null)
    setActionError(null)
    setRemovingIds((prev) => new Set(prev).add(target.preset_id))
    try {
      const result = await uninstallPreset(target.preset_id)
      if (!result.ok) throw new Error(result.error || 'remove failed')
      await onReload()
    } catch (err) {
      setActionError(`Couldn’t remove ${uploadedName(target)}: ${errorText(err)}`)
    } finally {
      setRemovingIds((prev) => {
        const next = new Set(prev)
        next.delete(target.preset_id)
        return next
      })
    }
  }, [onReload, removeTarget])

  const busy = chosen !== null || jobs.length > 0

  return (
    <section aria-labelledby="uploaded-workflows-heading" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <h2 id="uploaded-workflows-heading" className="text-sm font-semibold">Uploaded workflows</h2>
          <p className="text-xs text-muted-foreground">
            Your own ComfyUI workflows, prepared on Modal. They appear in the ComfyGen block&apos;s workflow list.
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={chooseFile}>
          <UploadIcon className="size-4" />
          Upload workflow
        </Button>
      </div>

      {fileError && <AlertPanel variant="error">{fileError}</AlertPanel>}
      {startError && <AlertPanel variant="error">{startError}</AlertPanel>}
      {actionError && <AlertPanel variant="error">{actionError}</AlertPanel>}

      {chosen && (
        <div className="space-y-2 rounded-md border border-border/70 p-3">
          <p className="break-all font-mono text-xs">{chosen.fileName}</p>
          <p className="text-xs text-muted-foreground">
            {chosen.format === 'ui'
              ? 'Prepare on Modal starts a small Modal GPU that installs its custom nodes and models onto your volume and converts it to API format. Nothing is generated.'
              : 'Prepare on Modal starts a small Modal GPU that installs its custom nodes and models onto your volume. Nothing is generated.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setChosen(null)} disabled={starting}>
              Discard
            </Button>
            <Button type="button" size="sm" onClick={() => prepareFile(chosen)} disabled={starting}>
              {starting ? 'Starting…' : 'Prepare on Modal'}
            </Button>
          </div>
        </div>
      )}

      {jobs.map((job) => (
        <PrepareJobCard
          key={job.prepare_id}
          job={job}
          canRetry={job.prepare_id in submitted}
          onCancel={() => cancelJob(job)}
          onDismiss={() => dismissJob(job)}
          onRetry={() => {
            const file = submitted[job.prepare_id]
            if (file) void prepareFile(file, job.prepare_id)
          }}
          onUploadAgain={chooseFile}
        />
      ))}

      {status === 'loading' ? (
        <div data-testid="uploaded-workflows-skeleton" className="space-y-2 rounded-md border border-border/70 p-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-3 w-32" />
        </div>
      ) : status === 'error' ? (
        <AlertPanel variant="error">
          <p>Couldn’t load uploaded workflows: {loadError}</p>
          <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => onReload()}>
            Retry
          </Button>
        </AlertPanel>
      ) : workflows.length > 0 ? (
        <ul aria-label="Uploaded workflows" className="divide-y divide-border/60 overflow-hidden rounded-md border border-border/70">
          {workflows.map((row) => (
            <UploadedWorkflowRow
              key={row.preset_id}
              row={row}
              removing={removingIds.has(row.preset_id)}
              onRemove={() => setRemoveTarget(row)}
            />
          ))}
        </ul>
      ) : busy ? null : (
        <EmptyState
          className="rounded-md border border-dashed border-border/70 py-8"
          title="No uploaded workflows yet."
          description="Upload a ComfyUI workflow JSON and prepare it on Modal to use it in the ComfyGen block."
          action={(
            <Button type="button" size="sm" variant="outline" onClick={chooseFile}>
              <UploadIcon className="size-4" />
              Upload workflow
            </Button>
          )}
        />
      )}

      <AlertDialog open={!!removeTarget} onOpenChange={(open) => { if (!open) setRemoveTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove uploaded workflow?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeTarget ? `Removes ${uploadedName(removeTarget)} from BlockFlow and the ComfyGen workflow list. ` : ''}
              The custom nodes and models it installed stay on your Modal volume.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRemove}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function UploadedWorkflowRow({
  row,
  removing,
  onRemove,
}: {
  row: InstalledPresetSummary
  removing: boolean
  onRemove: () => void
}) {
  const prepare = row.prepare
  const preparedAt = prepare?.prepared_at || row.updated_at
  const formatNote = prepare?.source_format === 'ui'
    ? ' · converted from a UI workflow'
    : prepare?.source_format === 'api' ? ' · API workflow' : ''
  const missingModels = prepare?.missing_models ?? []
  const missingNodes = prepare?.missing_node_types ?? []
  return (
    <li className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="truncate font-medium" data-testid="uploaded-name">{uploadedName(row)}</p>
        <p className="text-xs text-muted-foreground">Prepared {formatRelativeTime(preparedAt)}{formatNote}</p>
        {missingModels.length > 0 && (
          <p className="text-xs text-warning">Not on the volume: {missingModels.join(', ')}</p>
        )}
        {missingNodes.length > 0 && (
          <p className="text-xs text-warning">Node types still missing: {missingNodes.join(', ')}</p>
        )}
        {missingModels.length > 0 && <DownloadModelsHint />}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onRemove} disabled={removing}>
        {removing ? 'Removing…' : 'Remove'}
      </Button>
    </li>
  )
}

function RunningPrepareCard({ name, job, onCancel }: { name: string; job: PrepareJob; onCancel: () => void }) {
  // Ticks once a second so the elapsed time keeps moving between polls.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = job.started_at ? formatElapsedSeconds(now / 1000 - job.started_at) : ''
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-info/40 bg-info/5 p-3">
      <Loader2Icon className="mt-0.5 size-4 shrink-0 animate-spin text-info" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">Preparing {name} on Modal</p>
        <p className="text-xs text-muted-foreground">
          {[job.message, elapsed].filter(Boolean).join(' · ')}
        </p>
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}

function PrepareJobCard({
  job,
  canRetry,
  onCancel,
  onDismiss,
  onRetry,
  onUploadAgain,
}: {
  job: PrepareJob
  canRetry: boolean
  onCancel: () => void
  onDismiss: () => void
  onRetry: () => void
  onUploadAgain: () => void
}) {
  const name = job.name || 'workflow'

  if (job.state === 'running') {
    return <RunningPrepareCard name={name} job={job} onCancel={onCancel} />
  }

  if (job.state === 'error') {
    return (
      <AlertPanel variant="error" title={`Couldn’t prepare ${name}`}>
        <p className="break-words font-mono">{job.error}</p>
        <div className="mt-2 flex gap-2">
          {canRetry ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>Try again</Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={onUploadAgain}>Upload again</Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
        </div>
      </AlertPanel>
    )
  }

  if (job.state === 'cancelled') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 p-3">
        <p className="text-xs text-muted-foreground">Preparing {name} was cancelled.</p>
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
      </div>
    )
  }

  const missingModels = (job.result?.missing_models ?? []).map((model) => model.filename)
  const missing = jobMissingText(job)
  const title = job.save_error
    ? `${name} was prepared`
    : missing ? `${name} was prepared, but ${missing}` : `${name} is ready`
  const tone = missing || job.save_error
    ? 'border-warning/40 bg-warning/5'
    : 'border-success/40 bg-success/5'
  return (
    <div data-prepare-card className={`space-y-1.5 rounded-md border p-3 ${tone}`}>
      <div className="flex items-start justify-between gap-3">
        <p className={`font-medium ${missing || job.save_error ? 'text-warning' : 'text-success'}`}>{title}</p>
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
      </div>
      {job.result && <p className="text-xs text-muted-foreground">{summarizePrepare(job.result)}</p>}
      {missingModels.length > 0 && (
        <p className="text-xs text-warning">Not on the volume: {missingModels.join(', ')}</p>
      )}
      {missingModels.length > 0 && <DownloadModelsHint />}
      {job.save_error && <AlertPanel variant="warning">{job.save_error}</AlertPanel>}
    </div>
  )
}
