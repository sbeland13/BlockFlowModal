import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ComfyGenInputsSummary } from '../comfy-gen-inputs-summary'
import type { WorkflowInputsSummary } from '@/lib/comfy-gen-inputs'

const WRITER = { value: 'w1', label: '1. Prompt Writer (OpenRouter)' }

function summary(overrides: Partial<WorkflowInputsSummary> = {}): WorkflowInputsSummary {
  return {
    prompts: [
      { key: '329.text', label: 'Prompt (node 329)', source: 'workflow', text: 'placeholder' },
      { key: '350.text', label: 'Prompt (node 350)', source: 'workflow', text: 'placeholder' },
    ],
    media: [],
    attention: 0,
    ...overrides,
  }
}

function renderSummary(s: WorkflowInputsSummary) {
  const handlers = {
    onEditPrompts: vi.fn(),
    onUseWriter: vi.fn(),
    onAddWriter: vi.fn(),
    onAddMedia: vi.fn(),
  }
  render(<ComfyGenInputsSummary summary={s} {...handlers} />)
  return handlers
}

describe('ComfyGenInputsSummary', () => {
  it('renders nothing for a workflow without inputs', () => {
    const { container } = render(
      <ComfyGenInputsSummary
        summary={summary({ prompts: [] })}
        onEditPrompts={vi.fn()} onUseWriter={vi.fn()} onAddWriter={vi.fn()} onAddMedia={vi.fn()}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('shows that the prompts come from the workflow text, and that it is ready', () => {
    renderSummary(summary())

    const row = screen.getByTestId('comfy-gen-input-prompt')
    expect(within(row).getByText('Prompt · 2 fields')).toBeInTheDocument()
    expect(within(row).getByText('Workflow text: “placeholder”')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
  })

  it('offers to add a Prompt Writer when there is none, and to edit the prompts', async () => {
    const handlers = renderSummary(summary())

    await userEvent.click(screen.getByRole('button', { name: 'Add Prompt Writer' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit prompts' }))

    expect(handlers.onAddWriter).toHaveBeenCalledTimes(1)
    expect(handlers.onEditPrompts).toHaveBeenCalledTimes(1)
  })

  it('warns that a connected Prompt Writer is not used and offers to use it', async () => {
    const handlers = renderSummary(summary({ suggestedWriter: WRITER }))

    expect(screen.getByText('1. Prompt Writer (OpenRouter) is connected but not used')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Prompt Writer' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Use Prompt Writer' }))
    expect(handlers.onUseWriter).toHaveBeenCalledWith(WRITER)
  })

  it('names the writer that feeds every prompt', () => {
    renderSummary(summary({
      prompts: [
        { key: '329.text', label: 'Prompt (node 329)', source: 'upstream', sourceLabel: WRITER.label, text: '' },
        { key: '350.text', label: 'Prompt (node 350)', source: 'upstream', sourceLabel: WRITER.label, text: '' },
      ],
    }))

    expect(screen.getByText('From 1. Prompt Writer (OpenRouter)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Prompt Writer' })).not.toBeInTheDocument()
  })

  it('summarises mixed prompt sources', () => {
    renderSummary(summary({
      prompts: [
        { key: '329.text', label: 'Prompt (node 329)', source: 'upstream', sourceLabel: WRITER.label, text: '' },
        { key: '350.text', label: 'Prompt (node 350)', source: 'typed', text: 'refine' },
      ],
      suggestedWriter: WRITER,
    }))

    expect(screen.getByText('1 from a Prompt Writer, 1 typed')).toBeInTheDocument()
  })

  it('calls out an empty prompt and a removed source', () => {
    renderSummary(summary({
      prompts: [
        { key: '329.text', label: 'Prompt (node 329)', source: 'typed', text: '' },
        { key: '350.text', label: 'Prompt (node 350)', source: 'upstream-missing', text: '' },
      ],
      attention: 2,
    }))

    expect(screen.getByText('Prompt (node 329) is empty')).toBeInTheDocument()
    expect(screen.getByText('Prompt (node 350) lost its Prompt Writer')).toBeInTheDocument()
    expect(screen.getByText('2 need attention')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add Prompt Writer' })).toBeInTheDocument()
  })

  it('marks a missing image as required and offers to add an Upload Image block', async () => {
    const handlers = renderSummary(summary({
      prompts: [],
      media: [{ kind: 'image', nodeCount: 1, sourceCount: 0 }],
      attention: 1,
    }))

    const row = screen.getByTestId('comfy-gen-input-image')
    expect(within(row).getByText('Image')).toBeInTheDocument()
    expect(within(row).getByText('Required')).toBeInTheDocument()
    expect(within(row).getByText('Missing')).toBeInTheDocument()
    expect(screen.getByText('1 needs attention')).toBeInTheDocument()

    await userEvent.click(within(row).getByRole('button', { name: 'Add Upload Image' }))
    expect(handlers.onAddMedia).toHaveBeenCalledWith('image')
  })

  it('names the source of a connected video and offers no add button', () => {
    renderSummary(summary({
      prompts: [],
      media: [{ kind: 'video', nodeCount: 2, sourceCount: 2, sourceLabel: 'Video Upscale' }],
    }))

    const row = screen.getByTestId('comfy-gen-input-video')
    expect(within(row).getByText('Video · 2 nodes')).toBeInTheDocument()
    expect(within(row).getByText('From Video Upscale (+1 more)')).toBeInTheDocument()
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
  })
})
