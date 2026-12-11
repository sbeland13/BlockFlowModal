// Client for the ComfyGen block's "prepare on Modal" routes. Preparing runs
// `comfy-gen prepare` (ComfyGenModal): a small-GPU Modal worker installs a
// workflow's custom nodes and models onto the volume and converts UI-format
// workflows to API format, without generating anything.

const PREPARE_ENDPOINT = '/api/blocks/comfy_gen/prepare-workflow'
const PREPARE_STATUS_ENDPOINT = '/api/blocks/comfy_gen/prepare-status'
const PREPARE_CANCEL_ENDPOINT = '/api/blocks/comfy_gen/prepare-cancel'
const PREPARE_JOBS_ENDPOINT = '/api/blocks/comfy_gen/prepare-jobs'
const PREPARE_DISMISS_ENDPOINT = '/api/blocks/comfy_gen/prepare-dismiss'
const DEFAULT_POLL_MS = 2000

export type PrepareMissingModel = {
  filename: string
  class_type?: string
  download_url?: string
  save_path?: string
  node_id?: string
  input_field?: string
}

export type PrepareResult = {
  workflow: Record<string, unknown>
  source_format: 'ui' | 'api'
  converted: boolean
  installed_nodes: string[]
  missing_node_types: string[]
  downloaded_models: string[]
  missing_models: PrepareMissingModel[]
}

export type PrepareState = 'running' | 'done' | 'error' | 'cancelled'

export type PrepareStatus = {
  prepare_id: string
  state: PrepareState
  message: string
  source_format: 'ui' | 'api'
  remote_job_id: string | null
  error: string | null
  result: PrepareResult | null
  /** Uploaded file name without `.json`; a named prepare is saved on success. */
  name?: string | null
  /** Unix seconds. */
  started_at?: number
  /** Installed-preset id the prepared workflow was saved under. */
  saved_preset_id?: string | null
  /** Set when the prepare worked but saving the workflow did not. */
  save_error?: string | null
}

/** A prepare as GET /prepare-jobs lists it: the workflow body is left out. */
export type PrepareJob = Omit<PrepareStatus, 'result'> & {
  result: Omit<PrepareResult, 'workflow'> | null
}

/** ComfyUI's normal save format: a `nodes` array (API format is keyed by node id). */
export function isUiWorkflow(value: unknown): boolean {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Array.isArray((value as { nodes?: unknown }).nodes)
  )
}

/** 'ui' (saved from the ComfyUI editor), 'api' (node-id keyed), or null for anything else. */
export function workflowFormat(value: unknown): 'ui' | 'api' | null {
  if (isUiWorkflow(value)) return 'ui'
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const isApi = Object.values(value).some(
    (node) => typeof node === 'object' && node !== null && 'class_type' in node,
  )
  return isApi ? 'api' : null
}

async function readStatus(res: Response): Promise<PrepareStatus> {
  let body: (PrepareStatus & { ok?: boolean; error?: string | null }) | null = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok || !body || body.ok === false) {
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  return body
}

/**
 * Start a prepare. Pass `name` (the uploaded file's) to have the backend save
 * the prepared workflow under Presets → Uploaded workflows when it succeeds.
 */
export async function startPrepare(
  workflow: unknown,
  endpointId: string,
  signal?: AbortSignal,
  opts: { name?: string } = {},
): Promise<PrepareStatus> {
  const res = await fetch(PREPARE_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workflow, endpoint_id: endpointId, ...(opts.name ? { name: opts.name } : {}) }),
    signal,
  })
  return readStatus(res)
}

/** Recent prepares, newest first, including ones started from another page. */
export async function listPrepareJobs(signal?: AbortSignal): Promise<PrepareJob[]> {
  const res = await fetch(PREPARE_JOBS_ENDPOINT, { signal })
  let body: { ok?: boolean; error?: string; jobs?: PrepareJob[] } | null = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok || !body || body.ok === false || !Array.isArray(body.jobs)) {
    throw new Error(body?.error || `HTTP ${res.status}`)
  }
  return body.jobs
}

/** Hide a finished prepare from listPrepareJobs. */
export async function dismissPrepare(prepareId: string): Promise<void> {
  const res = await fetch(`${PREPARE_DISMISS_ENDPOINT}/${encodeURIComponent(prepareId)}`, { method: 'POST' })
  await readStatus(res)
}

export async function getPrepareStatus(prepareId: string, signal?: AbortSignal): Promise<PrepareStatus> {
  const res = await fetch(`${PREPARE_STATUS_ENDPOINT}/${encodeURIComponent(prepareId)}`, { signal })
  return readStatus(res)
}

export async function cancelPrepare(prepareId: string): Promise<PrepareStatus> {
  const res = await fetch(`${PREPARE_CANCEL_ENDPOINT}/${encodeURIComponent(prepareId)}`, { method: 'POST' })
  return readStatus(res)
}

function abortError(): DOMException {
  return new DOMException('Prepare polling aborted', 'AbortError')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Poll until the prepare leaves `running`; rejects with an AbortError when aborted. */
export async function pollPrepare(
  prepareId: string,
  opts: { intervalMs?: number; signal?: AbortSignal; onUpdate?: (status: PrepareStatus) => void } = {},
): Promise<PrepareStatus> {
  const intervalMs = opts.intervalMs ?? DEFAULT_POLL_MS
  for (;;) {
    if (opts.signal?.aborted) throw abortError()
    const status = await getPrepareStatus(prepareId, opts.signal)
    opts.onUpdate?.(status)
    if (status.state !== 'running') return status
    await sleep(intervalMs, opts.signal)
  }
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export function summarizePrepare(result: Omit<PrepareResult, 'workflow'>): string {
  const done: string[] = []
  if (result.installed_nodes.length > 0) done.push(`installed ${plural(result.installed_nodes.length, 'custom node pack')}`)
  if (result.downloaded_models.length > 0) done.push(`downloaded ${plural(result.downloaded_models.length, 'model')}`)
  let text = done.length > 0
    ? `Prepared on Modal: ${done.join(' and ')} onto the volume.`
    : result.missing_models.length > 0
      ? 'Prepared on Modal: its custom nodes were already on the volume; nothing was downloaded.'
      : 'Prepared on Modal: its custom nodes and models were already on the volume.'
  if (result.missing_node_types.length > 0) {
    text += ` Still missing node types: ${result.missing_node_types.join(', ')}.`
  }
  return text
}
