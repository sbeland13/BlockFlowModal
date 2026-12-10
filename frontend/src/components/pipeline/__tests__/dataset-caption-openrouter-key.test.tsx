import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { blockDef as datasetCaptionBlockDef } from '../custom_blocks/generated/dataset_caption'

type ExecuteFn = (inputs: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>

beforeEach(() => {
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('Dataset Caption without an OpenRouter key', () => {
  it('fails the run with a message that points to Settings, not .env', async () => {
    sessionStorage.setItem('block_cap1_model', JSON.stringify('vision/model'))
    sessionStorage.setItem('block_cap1_dataset_folder', JSON.stringify('my-dataset'))
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const body = String(input).endsWith('/health') ? { openrouter_key_present: false } : []
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
    })
    let execute: ExecuteFn | null = null
    const DatasetCaption = datasetCaptionBlockDef.component

    render(
      <DatasetCaption
        blockId="cap1"
        inputs={{}}
        setOutput={() => {}}
        registerExecute={(fn: ExecuteFn) => { execute = fn }}
        setStatusMessage={() => {}}
      />,
    )
    await screen.findByText('OpenRouter API key required')

    const run = execute!({}, new AbortController().signal)

    await expect(run).rejects.toThrow(/Settings/)
    await expect(run).rejects.not.toThrow(/\.env/)
  })
})
