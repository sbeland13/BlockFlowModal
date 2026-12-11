import { describe, expect, test, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { registerBlockDef } from '@/lib/pipeline/registry'

const pipelineMocks = vi.hoisted(() => ({
  addBlock: vi.fn(),
  getUpstreamProducers: vi.fn(() => [] as Array<{ blockId: string; blockIndex: number; blockLabel: string }>),
  getUpstreamProducerValues: vi.fn(() => [] as Array<{ blockId: string; blockIndex: number; blockLabel: string; value: unknown }>),
  pipeline: {
    blocks: [] as Array<{ id: string; type: string }>,
  },
}))

const bindingMocks = vi.hoisted(() => ({
  sourceOptions: [] as Array<{ value: string; label: string }>,
}))

vi.mock('@/lib/pipeline/pipeline-context', () => ({
  usePipeline: () => ({
    pipeline: pipelineMocks.pipeline,
    addBlock: pipelineMocks.addBlock,
    resetRuntimeFromBlock: vi.fn(),
    setBlockSource: vi.fn(),
    getUpstreamProducers: pipelineMocks.getUpstreamProducers,
    getUpstreamProducerValues: pipelineMocks.getUpstreamProducerValues,
    setBlockSourceMode: vi.fn(),
    setBlockSourceSelection: vi.fn(),
  }),
}))

vi.mock('@/lib/pipeline/block-bindings', () => ({
  MANUAL_SOURCE: '__manual__',
  useBlockBindings: () => ({
    get: () => ({ sourceOptions: bindingMocks.sourceOptions, value: '', setValue: vi.fn() }),
  }),
}))

vi.mock('@/lib/settings/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settings/client')>()
  return {
    ...actual,
    getEndpoint: vi.fn(async () => ({ endpoint_id: 'ep' })),
    listInstalledPresets: vi.fn(async () => []),
    getInstalledPreset: vi.fn(async () => null),
  }
})

import { blockDef } from '../custom_blocks/generated/comfy_gen'

const WRITER = { value: 'w1', label: '1. Prompt Writer (OpenRouter)' }

// MoP Pro + Z-Image Refine: two positive prompts with ComfyUI's default title.
const MOP_PROMPTS = [
  { node_id: '329', input_name: 'text', current_value: 'placeholder', label: 'CLIP Text Encode (Prompt)' },
  { node_id: '350', input_name: 'text', current_value: 'placeholder', label: 'CLIP Text Encode (Prompt)' },
]

let parseResponse: Record<string, unknown> = {}

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
  registerBlockDef({
    type: 'promptWriter', label: 'Prompt Writer (OpenRouter)', description: 'p', size: 'sm',
    inputs: [], outputs: [{ name: 'prompt', kind: 'text' }], canStart: true, component: () => null,
  } as unknown as Parameters<typeof registerBlockDef>[0])
})

function blockElement(registerExecute: (fn: unknown) => void = vi.fn(), setOutput = vi.fn()) {
  const Component = blockDef.component
  return (
    <Component
      blockId="b1" inputs={{}} setOutput={setOutput} registerExecute={registerExecute as never}
      setStatusMessage={vi.fn()} setExecutionStatus={vi.fn()} setOutputHint={vi.fn()}
      setHeaderActions={vi.fn()}
    />
  )
}

function renderBlock(registerExecute?: (fn: unknown) => void) {
  return render(blockElement(registerExecute))
}

function seed(key: string, value: unknown) {
  sessionStorage.setItem(`block_b1_${key}`, JSON.stringify(value))
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  vi.clearAllMocks()
  bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }]
  pipelineMocks.pipeline.blocks = [{ id: 'b1', type: 'comfyGen' }]
  pipelineMocks.getUpstreamProducers.mockReturnValue([])
  pipelineMocks.getUpstreamProducerValues.mockReturnValue([])
  parseResponse = { ok: true, text_overrides: MOP_PROMPTS, output_type: 'image' }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = url.includes('parse-workflow') ? parseResponse : { ok: true }
    return new Response(JSON.stringify(body), { status: 200 })
  }))
  seed('workflow', JSON.stringify({ '1': { class_type: 'SaveImage' } }))
  seed('text_overrides', MOP_PROMPTS)
  seed('text_values', { '329.text': 'placeholder', '350.text': 'placeholder' })
})

describe('ComfyGen inputs summary', () => {
  test('names the prompts plainly and opens them from Edit prompts', async () => {
    renderBlock()

    const summary = await screen.findByTestId('comfy-gen-inputs')
    expect(within(summary).getByText('Prompt · 2 fields')).toBeInTheDocument()
    expect(within(summary).getByText('Workflow text: “placeholder”')).toBeInTheDocument()
    expect(screen.getByText('Prompts')).toBeInTheDocument()
    expect(screen.queryByText('CLIP Text Encode (Prompt)')).not.toBeInTheDocument()
    expect(screen.queryByText('Prompt (node 329)')).not.toBeInTheDocument()

    await userEvent.click(within(summary).getByRole('button', { name: 'Edit prompts' }))

    expect(screen.getByText('Prompt (node 329)')).toBeInTheDocument()
    expect(screen.getByText('Prompt (node 350)')).toBeInTheDocument()
  })

  test('surfaces an unused Prompt Writer and routes every prompt to it', async () => {
    bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }, WRITER]
    pipelineMocks.pipeline.blocks = [{ id: 'w1', type: 'promptWriter' }, { id: 'b1', type: 'comfyGen' }]
    renderBlock()

    const summary = await screen.findByTestId('comfy-gen-inputs')
    expect(within(summary).getByText('1. Prompt Writer (OpenRouter) is connected but not used')).toBeInTheDocument()

    await userEvent.click(within(summary).getByRole('button', { name: 'Use Prompt Writer' }))

    expect(within(summary).getByText('From 1. Prompt Writer (OpenRouter)')).toBeInTheDocument()
    expect(JSON.parse(sessionStorage.getItem('block_b1_text_upstream') ?? '{}')).toEqual({
      '329.text': true,
      '350.text': true,
    })
    expect(JSON.parse(sessionStorage.getItem('block_b1_text_field_source') ?? '{}')).toEqual({
      '329.text': 'w1',
      '350.text': 'w1',
    })
  })

  test('adds a Prompt Writer before ComfyGen and routes the prompts to it', async () => {
    pipelineMocks.pipeline.blocks = [{ id: 'up', type: 'imageViewer' }, { id: 'b1', type: 'comfyGen' }]
    renderBlock()

    const summary = await screen.findByTestId('comfy-gen-inputs')
    await userEvent.click(within(summary).getByRole('button', { name: 'Add Prompt Writer' }))

    expect(pipelineMocks.addBlock).toHaveBeenCalledWith('promptWriter', 1)
    expect(JSON.parse(sessionStorage.getItem('block_b1_text_upstream') ?? '{}')).toEqual({
      '329.text': true,
      '350.text': true,
    })
  })

  test('marks a required image as missing and adds an Upload Image block for it', async () => {
    const loadNodes = [{ node_id: '10', class_type: 'LoadImage', field: 'image', current_value: 'x.png' }]
    parseResponse = { ...parseResponse, load_nodes: loadNodes }
    seed('load_nodes', loadNodes)
    seed('mappings', [{ node_id: '10', field: 'image', portKind: 'image' }])
    renderBlock()

    const row = await screen.findByTestId('comfy-gen-input-image')
    expect(within(row).getByText('Missing')).toBeInTheDocument()
    expect(screen.getByText('1 needs attention')).toBeInTheDocument()

    await userEvent.click(within(row).getByRole('button', { name: 'Add Upload Image' }))

    expect(pipelineMocks.addBlock).toHaveBeenCalledWith('uploadImageToTmpfiles', 0)
  })

  test('names the upstream source of a connected image', async () => {
    const loadNodes = [{ node_id: '10', class_type: 'LoadImage', field: 'image', current_value: 'x.png' }]
    parseResponse = { ...parseResponse, load_nodes: loadNodes }
    seed('load_nodes', loadNodes)
    seed('mappings', [{ node_id: '10', field: 'image', portKind: 'image' }])
    pipelineMocks.getUpstreamProducers.mockImplementation(((_id: string, kind: string) => (
      kind === 'image' ? [{ blockId: 'u1', blockIndex: 0, blockLabel: 'Upload Image' }] : []
    )) as never)
    renderBlock()

    const row = await screen.findByTestId('comfy-gen-input-image')
    expect(within(row).getByText('From Upload Image')).toBeInTheDocument()
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('ComfyGen prompts when the Prompt Writer goes away', () => {
  function connectWriter() {
    bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }, WRITER]
    pipelineMocks.pipeline.blocks = [{ id: 'w1', type: 'promptWriter' }, { id: 'b1', type: 'comfyGen' }]
  }
  // Removing the writer and disabling it look the same here: the pipeline
  // leaves a disabled block out of the upstream producers, so it drops out of
  // the prompt source options either way.
  function dropWriter() {
    bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }]
    pipelineMocks.pipeline.blocks = [{ id: 'b1', type: 'comfyGen' }]
  }

  beforeEach(() => {
    seed('text_upstream', { '329.text': true, '350.text': true })
    seed('text_field_source', { '329.text': 'w1', '350.text': 'w1' })
  })

  test('hands the prompts back for editing when the writer is removed, and back to the writer when it returns', async () => {
    connectWriter()
    const view = renderBlock()

    const summary = await screen.findByTestId('comfy-gen-inputs')
    expect(within(summary).getByText('From 1. Prompt Writer (OpenRouter)')).toBeInTheDocument()
    await userEvent.click(within(summary).getByRole('button', { name: 'Edit prompts' }))
    expect(screen.queryAllByDisplayValue('placeholder')).toHaveLength(0)

    dropWriter()
    view.rerender(blockElement())

    const boxes = await screen.findAllByDisplayValue('placeholder')
    expect(boxes).toHaveLength(2)
    expect(screen.queryByText(/From 1\. Prompt Writer/)).not.toBeInTheDocument()
    expect(within(summary).getByText('Workflow text: “placeholder”')).toBeInTheDocument()
    await userEvent.clear(boxes[0])
    await userEvent.type(boxes[0], 'a red fox')
    expect(screen.getByDisplayValue('a red fox')).toBeInTheDocument()

    connectWriter()
    view.rerender(blockElement())

    expect(await screen.findAllByText('From 1. Prompt Writer (OpenRouter)')).not.toHaveLength(0)
    expect(screen.queryByDisplayValue('a red fox')).not.toBeInTheDocument()
  })

  test('offers prompt variants again once the writer is gone', async () => {
    seed('automate_enabled', true)
    dropWriter()
    renderBlock()

    const summary = await screen.findByTestId('comfy-gen-inputs')
    await userEvent.click(within(summary).getByRole('button', { name: 'Edit prompts' }))

    expect(screen.getAllByRole('button', { name: /Add prompt variant/ })).toHaveLength(2)
  })

  test('a run sends the typed prompt once the writer is gone', async () => {
    seed('text_values', { '329.text': 'a red fox', '350.text': 'placeholder' })
    dropWriter()
    let execute: ((inputs: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) | undefined
    renderBlock((fn) => { execute = fn as typeof execute })
    await screen.findByTestId('comfy-gen-inputs')
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation((async (url: string) => {
      const body = url.includes('/run') ? { ok: false, error: 'stop after submit' }
        : url.includes('parse-workflow') ? parseResponse : { ok: true }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as never)

    await expect(execute!({}, new AbortController().signal)).rejects.toThrow('stop after submit')

    const runCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/blocks/comfy_gen/run'))
    expect(runCall).toBeDefined()
    const payload = JSON.parse(String((runCall![1] as RequestInit).body))
    expect(payload.overrides).toMatchObject({ '329.text': 'a red fox', '350.text': 'placeholder' })
  })
})

describe('ComfyGen runs several prompts in one Modal worker', () => {
  type Execute = (inputs: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
  type BatchBody = { workflow: unknown; endpoint_id?: string; items: Array<{ overrides?: Record<string, string>; file_inputs?: unknown }> }

  beforeEach(() => {
    seed('text_upstream', { '329.text': true, '350.text': true })
    seed('text_field_source', { '329.text': 'w1', '350.text': 'w1' })
    bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }, WRITER]
    pipelineMocks.pipeline.blocks = [{ id: 'w1', type: 'promptWriter' }, { id: 'b1', type: 'comfyGen' }]
  })

  async function runPrompts(prompts: string[], batchReply?: (body: BatchBody) => unknown) {
    let execute: Execute | undefined
    const setOutput = vi.fn()
    render(blockElement((fn) => { execute = fn as Execute }, setOutput))
    await screen.findByTestId('comfy-gen-inputs')
    const batches: BatchBody[] = []
    let nextJob = 0
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation((async (url: string, init?: RequestInit) => {
      let body: unknown = { ok: true }
      if (url.endsWith('/api/blocks/comfy_gen/run-batch')) {
        const sent = JSON.parse(String(init!.body)) as BatchBody
        batches.push(sent)
        body = batchReply ? batchReply(sent) : { ok: true, job_ids: sent.items.map(() => `j${++nextJob}`) }
      } else if (url.includes('/api/blocks/comfy_gen/status/')) {
        const id = url.split('/').pop()
        body = { job: { job_id: id, status: 'COMPLETED', local_image_url: `/outputs/${id}.png`, seed: 7 } }
      } else if (url.includes('parse-workflow')) {
        body = parseResponse
      }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as never)
    const result = execute!({ prompt: prompts }, new AbortController().signal)
    return { result, batches, setOutput, fetchMock }
  }

  const promptsSent = (batch: BatchBody) => batch.items.map((item) => item.overrides?.['329.text'])

  test("the writer's prompts go to Modal as one batch and each result shows as it lands", async () => {
    const { result, batches, setOutput, fetchMock } = await runPrompts(['a cat', 'a dog', 'a fox'])
    await result

    expect(batches).toHaveLength(1)
    expect(promptsSent(batches[0])).toEqual(['a cat', 'a dog', 'a fox'])
    expect(batches[0].items.map((item) => item.overrides?.['350.text'])).toEqual(['a cat', 'a dog', 'a fox'])
    expect(batches[0].endpoint_id).toBe('ep')
    expect(batches[0].workflow).toEqual({ '1': { class_type: 'SaveImage' } })
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/blocks/comfy_gen/run'))).toBe(false)
    const images = setOutput.mock.calls.filter(([port]) => port === 'image').map(([, value]) => value)
    expect(typeof images[0]).toBe('string')
    expect(images.at(-1)).toEqual(expect.arrayContaining(['/outputs/j1.png', '/outputs/j2.png', '/outputs/j3.png']))
    expect(images.at(-1)).toHaveLength(3)
  })

  test('the workers setting splits a batch evenly across that many workers', async () => {
    seed('batch_workers', 2)

    const { result, batches } = await runPrompts(['a', 'b', 'c'])
    await result

    expect(batches.map(promptsSent)).toEqual([['a', 'b'], ['c']])
  })

  test('an older parallel setting no longer spreads prompts over several workers', async () => {
    seed('max_parallel', 5)

    const { result, batches } = await runPrompts(['a', 'b', 'c'])
    await result

    expect(batches).toHaveLength(1)
  })

  test('with prompts from the writer, the workers setting can be changed', async () => {
    renderBlock()

    const picker = await screen.findByRole('combobox', { name: 'Modal workers' })
    expect(picker).toHaveValue('1')
    await userEvent.selectOptions(picker, '3')

    expect(JSON.parse(sessionStorage.getItem('block_b1_batch_workers')!)).toBe(3)
    expect(screen.getByText(/prompts from upstream blocks run on/i)).toBeInTheDocument()
  })

  test('without a writer or automation there is no workers setting', async () => {
    bindingMocks.sourceOptions = [{ value: '__manual__', label: 'Manual' }]
    pipelineMocks.pipeline.blocks = [{ id: 'b1', type: 'comfyGen' }]
    renderBlock()

    await screen.findByTestId('comfy-gen-inputs')
    expect(screen.queryByRole('combobox', { name: 'Modal workers' })).not.toBeInTheDocument()
  })

  test('a batch the backend refuses fails each of its prompts with the reason', async () => {
    const { result } = await runPrompts(['a', 'b'], () => ({ ok: false, error: 'Item 2: File not found' }))

    await expect(result).rejects.toThrow('All 2 jobs failed')
  })
})
