import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

// The ComfyGen block's "prepare on Modal" flow: a UI-format workflow upload is
// held until the Modal worker installs its nodes/models onto the volume and
// returns the converted API workflow, which then loads like any upload.

const filePicker = vi.hoisted(() => ({ next: null as File | null }))
const api = vi.hoisted(() => ({
  calls: [] as Array<{ url: string; body: unknown }>,
  statuses: [] as unknown[],
  startResponse: null as unknown,
}))

vi.mock('@/lib/file-picker', () => ({
  pickFiles: vi.fn(async () => (filePicker.next ? [filePicker.next] : [])),
}))

vi.mock('@/lib/pipeline/pipeline-context', () => ({
  usePipeline: () => ({
    pipeline: { blocks: [{ id: 'b1', type: 'comfyGen' }] },
    addBlock: vi.fn(),
    resetRuntimeFromBlock: vi.fn(),
    setBlockSource: vi.fn(),
    getUpstreamProducers: vi.fn(() => []),
    getUpstreamProducerValues: vi.fn(() => []),
    setBlockSourceMode: vi.fn(),
    setBlockSourceSelection: vi.fn(),
  }),
}))

vi.mock('@/lib/pipeline/block-bindings', () => ({
  MANUAL_SOURCE: '__manual__',
  useBlockBindings: () => ({ get: () => ({ sourceOptions: [], value: '', setValue: vi.fn() }) }),
}))

vi.mock('@/lib/settings/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settings/client')>()
  return {
    ...actual,
    getEndpoint: vi.fn(async () => ({ endpoint_id: 'comfy-gen' })),
    listInstalledPresets: vi.fn(async () => []),
    getInstalledPreset: vi.fn(async () => null),
  }
})

import { blockDef } from '../custom_blocks/generated/comfy_gen'

const UI_WORKFLOW = { nodes: [{ id: 1, type: 'KSampler' }], links: [] }
const API_WORKFLOW = { '1': { class_type: 'KSampler', inputs: { seed: 1 } } }

const running = (message = 'Installing 1 missing custom node type(s)') => ({
  ok: true, prepare_id: 'p1', state: 'running', message, source_format: 'ui',
  remote_job_id: 'fc-1', error: null, result: null,
})

const done = (overrides: Record<string, unknown> = {}) => ({
  ...running('Workflow prepared'),
  state: 'done',
  result: {
    workflow: API_WORKFLOW,
    source_format: 'ui',
    converted: true,
    installed_nodes: ['ComfyUI-Custom'],
    missing_node_types: [],
    downloaded_models: ['style.safetensors'],
    missing_models: [{ filename: 'gone.safetensors', class_type: 'VAELoader' }],
    ...overrides,
  },
})

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

function renderBlock() {
  const Component = blockDef.component
  return render(
    <Component
      blockId="b1" inputs={{}} setOutput={vi.fn()} registerExecute={vi.fn()}
      setStatusMessage={vi.fn()} setExecutionStatus={vi.fn()} setOutputHint={vi.fn()}
      setHeaderActions={vi.fn()}
    />,
  )
}

function jsonFile(name: string, obj: unknown): File {
  return new File([JSON.stringify(obj)], name, { type: 'application/json' })
}

function callsTo(fragment: string) {
  return api.calls.filter((c) => c.url.includes(fragment))
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  vi.clearAllMocks()
  filePicker.next = null
  api.calls = []
  api.statuses = []
  api.startResponse = running('Starting a Modal worker...')
  localStorage.setItem('comfy_gen_advanced_mode', '1')
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    api.calls.push({ url, body })
    if (url.includes('parse-workflow')) return new Response(JSON.stringify({ ok: true, output_type: 'image' }))
    if (url.includes('prepare-workflow')) {
      const start = api.startResponse as { ok: boolean }
      return new Response(JSON.stringify(start), { status: start.ok ? 200 : 400 })
    }
    if (url.includes('prepare-status')) {
      const next = api.statuses.length > 1 ? api.statuses.shift() : api.statuses[0]
      return new Response(JSON.stringify(next ?? running()))
    }
    if (url.includes('prepare-cancel')) {
      return new Response(JSON.stringify({ ...running('Cancelled'), state: 'cancelled' }))
    }
    return new Response(JSON.stringify({ ok: true }))
  }))
})

async function loadUiWorkflow() {
  renderBlock()
  filePicker.next = jsonFile('my-ui-workflow.json', UI_WORKFLOW)
  fireEvent.click(await screen.findByText('Load JSON'))
  return screen.findByRole('button', { name: 'Prepare on Modal' })
}

describe('ComfyGen block: prepare a workflow on Modal', () => {
  test('a UI workflow upload waits for Prepare instead of being parsed', async () => {
    await loadUiWorkflow()

    expect(screen.getByText(/my-ui-workflow\.json/)).toBeInTheDocument()
    expect(screen.getByText(/install its custom nodes and models onto your volume/i)).toBeInTheDocument()
    expect(callsTo('parse-workflow')).toHaveLength(0)
    expect(callsTo('prepare-workflow')).toHaveLength(0)
  })

  test('preparing installs on Modal, then loads the converted API workflow', async () => {
    api.statuses = [running(), done()]
    const prepareButton = await loadUiWorkflow()

    fireEvent.click(prepareButton)

    // One 'running' poll, then the block waits its 2s interval before 'done'.
    expect(await screen.findByText(
      'Prepared on Modal: installed 1 custom node pack and downloaded 1 model onto the volume.',
      {}, { timeout: 4000 },
    )).toBeInTheDocument()
    expect(callsTo('prepare-status')).toHaveLength(2)
    expect(callsTo('prepare-workflow')[0].body).toEqual({ workflow: UI_WORKFLOW, endpoint_id: 'comfy-gen' })
    await waitFor(() => {
      expect(callsTo('parse-workflow').at(-1)?.body).toEqual({ workflow: API_WORKFLOW })
    })
    expect(JSON.parse(JSON.parse(sessionStorage.getItem('block_b1_workflow') ?? '""'))).toEqual(API_WORKFLOW)
    expect(screen.getByText('gone.safetensors')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Prepare on Modal' })).not.toBeInTheDocument()
  })

  test('a failed prepare shows the error and offers to try again', async () => {
    api.statuses = [{ ...running(), state: 'error', error: 'RuntimeError: git clone failed' }]
    const prepareButton = await loadUiWorkflow()

    fireEvent.click(prepareButton)

    expect(await screen.findByText('RuntimeError: git clone failed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(callsTo('parse-workflow')).toHaveLength(0)
  })

  test('a prepare the backend refuses to start shows its message', async () => {
    api.startResponse = { ok: false, error: 'workflow must be a ComfyUI API or UI format workflow' }
    const prepareButton = await loadUiWorkflow()

    fireEvent.click(prepareButton)

    expect(await screen.findByText('workflow must be a ComfyUI API or UI format workflow')).toBeInTheDocument()
    expect(callsTo('prepare-status')).toHaveLength(0)
  })

  test('Cancel stops a running prepare', async () => {
    api.statuses = [running('Downloading missing model 1/2')]
    const prepareButton = await loadUiWorkflow()
    fireEvent.click(prepareButton)
    await screen.findByText('Downloading missing model 1/2')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Preparation cancelled.')).toBeInTheDocument()
    expect(callsTo('prepare-cancel/p1')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Prepare on Modal' })).toBeInTheDocument()
  })

  test('an API workflow loads directly and can install its nodes and models', async () => {
    api.statuses = [done({ source_format: 'api', converted: false, missing_models: [] })]
    renderBlock()
    filePicker.next = jsonFile('api.json', API_WORKFLOW)
    fireEvent.click(await screen.findByText('Load JSON'))
    await waitFor(() => expect(callsTo('parse-workflow')).toHaveLength(1))
    expect(screen.queryByRole('button', { name: 'Prepare on Modal' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Install nodes & models' }))

    expect(await screen.findByText(
      'Prepared on Modal: installed 1 custom node pack and downloaded 1 model onto the volume.',
    )).toBeInTheDocument()
    expect(callsTo('prepare-workflow')[0].body).toEqual({ workflow: API_WORKFLOW, endpoint_id: 'comfy-gen' })
    expect(callsTo('parse-workflow')).toHaveLength(1)
  })
})
