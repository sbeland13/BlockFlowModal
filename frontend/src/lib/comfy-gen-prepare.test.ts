import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  cancelPrepare,
  dismissPrepare,
  isUiWorkflow,
  listPrepareJobs,
  pollPrepare,
  startPrepare,
  summarizePrepare,
  workflowFormat,
  type PrepareResult,
  type PrepareStatus,
} from './comfy-gen-prepare'

const API = { '1': { class_type: 'KSampler', inputs: {} } }

const result = (overrides: Partial<PrepareResult> = {}): PrepareResult => ({
  workflow: API,
  source_format: 'ui',
  converted: true,
  installed_nodes: [],
  missing_node_types: [],
  downloaded_models: [],
  missing_models: [],
  ...overrides,
})

const status = (overrides: Partial<PrepareStatus> = {}): PrepareStatus => ({
  prepare_id: 'p1',
  state: 'running',
  message: 'Installing',
  source_format: 'ui',
  remote_job_id: null,
  error: null,
  result: null,
  ...overrides,
})

function respond(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), { status: statusCode })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('isUiWorkflow', () => {
  test('recognizes ComfyUI UI workflows by their nodes array', () => {
    expect(isUiWorkflow({ nodes: [], links: [] })).toBe(true)
    expect(isUiWorkflow({ nodes: [{ id: 1 }] })).toBe(true)
  })

  test.each([[API], [null], [undefined], [[]], ['text'], [{ nodes: {} }]])('rejects %j', (value) => {
    expect(isUiWorkflow(value)).toBe(false)
  })
})

describe('workflowFormat', () => {
  test('tells UI workflows from API workflows', () => {
    expect(workflowFormat({ nodes: [], links: [] })).toBe('ui')
    expect(workflowFormat(API)).toBe('api')
    expect(workflowFormat({ '247:246': { class_type: 'CLIPTextEncode', inputs: {} } })).toBe('api')
  })

  test.each([[null], [undefined], [[]], ['text'], [{}], [{ nodes: {} }], [{ '1': { inputs: {} } }]])(
    'returns null for %j',
    (value) => {
      expect(workflowFormat(value)).toBeNull()
    },
  )
})

describe('prepare client', () => {
  test('startPrepare posts the workflow and endpoint, returning the job', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, ...status() }))

    const job = await startPrepare({ nodes: [] }, 'comfy-gen')

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-workflow', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow: { nodes: [] }, endpoint_id: 'comfy-gen' }),
    }))
    expect(job.prepare_id).toBe('p1')
    expect(job.state).toBe('running')
  })

  test('startPrepare sends the uploaded file name so the backend saves the result', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, ...status({ name: 'krea' }) }))

    const job = await startPrepare({ nodes: [] }, '', undefined, { name: 'krea.json' })

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-workflow', expect.objectContaining({
      body: JSON.stringify({ workflow: { nodes: [] }, endpoint_id: '', name: 'krea.json' }),
    }))
    expect(job.name).toBe('krea')
  })

  test('listPrepareJobs returns the recent prepares', async () => {
    const jobs = [
      { ...status({ prepare_id: 'p2', name: 'two' }), started_at: 2 },
      { ...status({ prepare_id: 'p1', state: 'done', name: 'one', saved_preset_id: 'uploaded-one' }), started_at: 1 },
    ]
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, jobs }))

    const listed = await listPrepareJobs()

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-jobs', expect.anything())
    expect(listed.map((j) => [j.prepare_id, j.name])).toEqual([['p2', 'two'], ['p1', 'one']])
    expect(listed[1].saved_preset_id).toBe('uploaded-one')
  })

  test('listPrepareJobs throws when the backend fails', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ detail: 'Not Found' }, 404))

    await expect(listPrepareJobs()).rejects.toThrow('HTTP 404')
  })

  test('dismissPrepare posts to the dismiss route', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, ...status({ state: 'done' }) }))

    await dismissPrepare('p 1')

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-dismiss/p%201', { method: 'POST' })
  })

  test('dismissPrepare throws the backend error message', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: false, error: 'prepare is still running' }, 409))

    await expect(dismissPrepare('p1')).rejects.toThrow('prepare is still running')
  })

  test('startPrepare throws the backend error message', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: false, error: 'workflow must be a ComfyUI API or UI format workflow' }, 400))

    await expect(startPrepare({}, '')).rejects.toThrow('workflow must be a ComfyUI API or UI format workflow')
  })

  test('pollPrepare reports each update and stops at a final state', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond({ ok: true, ...status({ message: 'Waiting for a Modal worker...' }) }))
      .mockResolvedValueOnce(respond({ ok: true, ...status({ state: 'done', result: result() }) }))
    const updates: string[] = []

    const final = await pollPrepare('p1', { intervalMs: 1, onUpdate: (s) => updates.push(s.state) })

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-status/p1', expect.anything())
    expect(updates).toEqual(['running', 'done'])
    expect(final.result?.workflow).toEqual(API)
  })

  test('pollPrepare stops when aborted', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, ...status() }))
    const ctrl = new AbortController()

    const polling = pollPrepare('p1', { intervalMs: 50, signal: ctrl.signal })
    ctrl.abort()

    await expect(polling).rejects.toThrow(/abort/i)
  })

  test('cancelPrepare posts to the cancel route', async () => {
    vi.mocked(fetch).mockResolvedValue(respond({ ok: true, ...status({ state: 'cancelled' }) }))

    const job = await cancelPrepare('p1')

    expect(fetch).toHaveBeenCalledWith('/api/blocks/comfy_gen/prepare-cancel/p1', { method: 'POST' })
    expect(job.state).toBe('cancelled')
  })
})

describe('summarizePrepare', () => {
  test('says what was installed and downloaded', () => {
    expect(summarizePrepare(result({ installed_nodes: ['A'], downloaded_models: ['a', 'b'] })))
      .toBe('Prepared on Modal: installed 1 custom node pack and downloaded 2 models onto the volume.')
  })

  test('says when everything was already on the volume', () => {
    expect(summarizePrepare(result())).toBe(
      'Prepared on Modal: its custom nodes and models were already on the volume.',
    )
  })

  test('does not claim the models were there when some are missing', () => {
    expect(summarizePrepare(result({ missing_models: [{ filename: 'qwen_image_pid.pth' }] }))).toBe(
      'Prepared on Modal: its custom nodes were already on the volume; nothing was downloaded.',
    )
  })

  test('names node types that are still missing', () => {
    expect(summarizePrepare(result({ installed_nodes: ['A', 'B'], missing_node_types: ['Foo', 'Bar'] })))
      .toBe('Prepared on Modal: installed 2 custom node packs onto the volume. Still missing node types: Foo, Bar.')
  })
})
