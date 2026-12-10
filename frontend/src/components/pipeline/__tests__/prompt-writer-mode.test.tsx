import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { blockDef } from '../custom_blocks/generated/prompt_writer'

const VIDEO_SYSTEM_PROMPT = 'You write prompts for 8-second video shots.'
const IMAGE_PROMPT_START = 'You are writing a concise visual description for AI image generation.'

let generateBodies: Array<Record<string, unknown>> = []

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  generateBodies = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    let body: unknown = { ok: true }
    if (url.startsWith('/api/blocks/prompt_writer/settings')) {
      body = {
        ok: true,
        has_api_key: true,
        settings: { system_prompt: VIDEO_SYSTEM_PROMPT, model: 'x-ai/grok-4.1-fast', temperature: 0.6, max_tokens: 1000 },
        fanout_limits: { max_variants: 8, max_parallel: 4 },
      }
    } else if (url.startsWith('/api/blocks/prompt_writer/models')) {
      body = { ok: true, models: [{ id: 'x-ai/grok-4.1-fast', context_length: 1000 }] }
    } else if (url.startsWith('/api/blocks/prompt_writer/generate')) {
      generateBodies.push(JSON.parse(String(init?.body)))
      body = { ok: true, output_text: 'a generated prompt' }
    } else if (url.startsWith('/api/prompt-library')) {
      body = { ok: true, prompts: [] }
    }
    return new Response(JSON.stringify(body), { status: 200 })
  }))
})

type Execute = () => Promise<unknown>

function blockElement(onExecute: (fn: Execute) => void = () => {}) {
  const Component = blockDef.component
  return (
    <Component
      blockId="pw1" inputs={{}} setOutput={vi.fn()} registerExecute={onExecute as never}
      setStatusMessage={vi.fn()} setExecutionStatus={vi.fn()} setOutputHint={vi.fn()}
      setHeaderActions={vi.fn()}
    />
  )
}

async function openSystemPrompt() {
  await userEvent.click(screen.getByText('System Prompt'))
  return screen.getByRole('textbox', { name: 'System prompt' }) as HTMLTextAreaElement
}

describe('Prompt Writer image/video toggle', () => {
  test('starts on Video with the video system prompt', async () => {
    render(blockElement())

    const video = await screen.findByRole('button', { name: 'Video' })
    const image = screen.getByRole('button', { name: 'Image' })
    expect(video).toHaveAttribute('aria-pressed', 'true')
    expect(image).toHaveAttribute('aria-pressed', 'false')

    const systemPrompt = await openSystemPrompt()
    await waitFor(() => expect(systemPrompt.value).toBe(VIDEO_SYSTEM_PROMPT))
    expect(screen.getByPlaceholderText('Describe what kind of video prompt you want...')).toBeInTheDocument()
  })

  test('switching to Image uses the image system prompt, in the box and in the request', async () => {
    let execute: Execute | undefined
    render(blockElement((fn) => { execute = fn }))
    const systemPrompt = await openSystemPrompt()
    await waitFor(() => expect(systemPrompt.value).toBe(VIDEO_SYSTEM_PROMPT))

    await userEvent.click(screen.getByRole('button', { name: 'Image' }))

    expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Video' })).toHaveAttribute('aria-pressed', 'false')
    expect(systemPrompt.value.startsWith(IMAGE_PROMPT_START)).toBe(true)
    const userPrompt = screen.getByPlaceholderText('Describe what kind of image prompt you want...')

    await userEvent.type(userPrompt, 'a fox in snow')
    await execute!()

    expect(generateBodies).toHaveLength(1)
    expect(generateBodies[0].mode).toBe('image')
    expect(String(generateBodies[0].system_prompt).startsWith(IMAGE_PROMPT_START)).toBe(true)
    expect(generateBodies[0].user_prompt).toBe('a fox in snow')
  })

  test('each mode keeps its own edited system prompt', async () => {
    render(blockElement())
    const systemPrompt = await openSystemPrompt()
    await waitFor(() => expect(systemPrompt.value).toBe(VIDEO_SYSTEM_PROMPT))

    await userEvent.click(screen.getByRole('button', { name: 'Image' }))
    await userEvent.clear(systemPrompt)
    await userEvent.type(systemPrompt, 'Describe one still photo.')

    await userEvent.click(screen.getByRole('button', { name: 'Video' }))
    expect(systemPrompt.value).toBe(VIDEO_SYSTEM_PROMPT)

    await userEvent.click(screen.getByRole('button', { name: 'Image' }))
    expect(systemPrompt.value).toBe('Describe one still photo.')
  })

  test('remembers the choice when the block is shown again', async () => {
    const first = render(blockElement())
    await userEvent.click(await screen.findByRole('button', { name: 'Image' }))
    first.unmount()

    render(blockElement())

    expect(await screen.findByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true')
  })
})
