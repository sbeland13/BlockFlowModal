import { describe, expect, it } from 'vitest'
import {
  promptFieldLabels,
  promptGroupLabel,
  summarizeWorkflowInputs,
  type SummarizeArgs,
} from './comfy-gen-inputs'
import type { TextOverrideInfo } from './comfygen-overrides'

// The MoP Pro + Z-Image Refine preset: two positive prompts, both carrying
// ComfyUI's default node title and a placeholder value.
const MOP_PROMPTS: TextOverrideInfo[] = [
  { node_id: '329', input_name: 'text', current_value: 'placeholder', label: 'CLIP Text Encode (Prompt)' },
  { node_id: '350', input_name: 'text', current_value: 'placeholder', label: 'CLIP Text Encode (Prompt)' },
]

const WRITER = { value: 'w1', label: '1. Prompt Writer (OpenRouter)' }

function args(overrides: Partial<SummarizeArgs> = {}): SummarizeArgs {
  return {
    textOverrides: MOP_PROMPTS,
    textValues: { '329.text': 'placeholder', '350.text': 'placeholder' },
    textUpstreamFlags: {},
    fieldSource: () => undefined,
    writers: [],
    writerText: new Map(),
    mediaMappings: [],
    mediaProducers: { image: [], video: [] },
    ...overrides,
  }
}

describe('prompt labels', () => {
  it('renames ComfyUI default titles and tells duplicates apart by node', () => {
    expect(promptFieldLabels(MOP_PROMPTS)).toEqual({
      '329.text': 'Prompt (node 329)',
      '350.text': 'Prompt (node 350)',
    })
  })

  it('calls a lone default-titled field just Prompt', () => {
    expect(promptFieldLabels([MOP_PROMPTS[0]])).toEqual({ '329.text': 'Prompt' })
  })

  it('treats the backend fallback "Prompt #id" title as generic', () => {
    const fields = [{ node_id: '12', input_name: 'text', current_value: '', label: 'Prompt #12' }]
    expect(promptFieldLabels(fields)).toEqual({ '12.text': 'Prompt' })
  })

  it('treats a field stored without a title as generic', () => {
    const fields = [{ node_id: '6', input_name: 'text', current_value: '' }] as unknown as TextOverrideInfo[]
    expect(promptFieldLabels(fields)).toEqual({ '6.text': 'Prompt' })
    expect(promptGroupLabel(undefined as unknown as string, 2)).toBe('Prompts')
  })

  it('keeps author titles and adds the field name', () => {
    const fields: TextOverrideInfo[] = [
      { node_id: '6', input_name: 'text', current_value: '', label: 'Segment 1 Prompt' },
      { node_id: '9', input_name: 'subject', current_value: '', label: 'Prompt Builder', field_name: 'subject' },
    ]
    expect(promptFieldLabels(fields)).toEqual({
      '6.text': 'Segment 1 Prompt',
      '9.subject': 'Prompt Builder · subject',
    })
  })

  it('names default-titled groups Prompt or Prompts and leaves author titles alone', () => {
    expect(promptGroupLabel('CLIP Text Encode (Prompt)', 2)).toBe('Prompts')
    expect(promptGroupLabel('CLIP Text Encode (Prompt)', 1)).toBe('Prompt')
    expect(promptGroupLabel('Segment Prompts', 3)).toBe('Segment Prompts')
  })
})

describe('summarizeWorkflowInputs', () => {
  it('reports workflow text when nothing was typed or connected', () => {
    const summary = summarizeWorkflowInputs(args())

    expect(summary.prompts.map((p) => [p.label, p.source, p.text])).toEqual([
      ['Prompt (node 329)', 'workflow', 'placeholder'],
      ['Prompt (node 350)', 'workflow', 'placeholder'],
    ])
    expect(summary.media).toEqual([])
    expect(summary.attention).toBe(0)
  })

  it('reports typed text as typed', () => {
    const summary = summarizeWorkflowInputs(args({
      textValues: { '329.text': '  a red fox  ', '350.text': 'placeholder' },
    }))

    expect(summary.prompts[0]).toMatchObject({ source: 'typed', text: 'a red fox' })
    expect(summary.prompts[1].source).toBe('workflow')
  })

  it('flags an empty prompt as needing attention', () => {
    const summary = summarizeWorkflowInputs(args({
      textValues: { '329.text': '   ', '350.text': 'placeholder' },
    }))

    expect(summary.prompts[0]).toMatchObject({ source: 'typed', text: '' })
    expect(summary.attention).toBe(1)
  })

  it('suggests a connected Prompt Writer that no field uses yet', () => {
    const summary = summarizeWorkflowInputs(args({ writers: [WRITER] }))

    expect(summary.suggestedWriter).toEqual(WRITER)
    expect(summary.prompts.every((p) => p.source === 'workflow')).toBe(true)
  })

  it('reports fields fed by a Prompt Writer with its current text', () => {
    const summary = summarizeWorkflowInputs(args({
      writers: [WRITER],
      textUpstreamFlags: { '329.text': true, '350.text': true },
      fieldSource: () => 'w1',
      writerText: new Map([['w1', 'A cinematic portrait']]),
    }))

    expect(summary.prompts.map((p) => [p.source, p.sourceLabel, p.text])).toEqual([
      ['upstream', WRITER.label, 'A cinematic portrait'],
      ['upstream', WRITER.label, 'A cinematic portrait'],
    ])
    expect(summary.suggestedWriter).toBeUndefined()
    expect(summary.attention).toBe(0)
  })

  it('still suggests the writer while one field is manual', () => {
    const summary = summarizeWorkflowInputs(args({
      writers: [WRITER],
      textUpstreamFlags: { '329.text': true },
      fieldSource: () => 'w1',
    }))

    expect(summary.prompts.map((p) => p.source)).toEqual(['upstream', 'workflow'])
    expect(summary.suggestedWriter).toEqual(WRITER)
  })

  it('suggests the closest writer when several are upstream', () => {
    const closest = { value: 'w5', label: '5. I2V Prompt Writer (OpenRouter)' }
    const summary = summarizeWorkflowInputs(args({ writers: [WRITER, closest] }))

    expect(summary.suggestedWriter).toEqual(closest)
  })

  it('flags a field still bound to a Prompt Writer that was removed', () => {
    const summary = summarizeWorkflowInputs(args({
      textUpstreamFlags: { '329.text': true },
      fieldSource: () => undefined,
    }))

    expect(summary.prompts[0].source).toBe('upstream-missing')
    expect(summary.attention).toBe(1)
  })

  it('marks a required image without an upstream source as missing', () => {
    const summary = summarizeWorkflowInputs(args({
      textOverrides: [],
      mediaMappings: [{ portKind: 'image' }, { portKind: 'image' }],
    }))

    expect(summary.media).toEqual([{ kind: 'image', nodeCount: 2, sourceCount: 0, sourceLabel: undefined }])
    expect(summary.attention).toBe(1)
  })

  it('names the closest upstream source for a connected input', () => {
    const summary = summarizeWorkflowInputs(args({
      textOverrides: [],
      mediaMappings: [{ portKind: 'video' }],
      mediaProducers: {
        image: [],
        video: [
          { blockId: 'a', blockLabel: 'Video Loader' },
          { blockId: 'b', blockLabel: 'Video Upscale' },
        ],
      },
    }))

    expect(summary.media).toEqual([{ kind: 'video', nodeCount: 1, sourceCount: 2, sourceLabel: 'Video Upscale' }])
    expect(summary.attention).toBe(0)
  })

  it('lists image before video and is empty for a workflow with no inputs', () => {
    const both = summarizeWorkflowInputs(args({
      textOverrides: [],
      mediaMappings: [{ portKind: 'video' }, { portKind: 'image' }],
    }))
    expect(both.media.map((m) => m.kind)).toEqual(['image', 'video'])

    const none = summarizeWorkflowInputs(args({ textOverrides: [] }))
    expect(none).toMatchObject({ prompts: [], media: [], attention: 0 })
  })

  it('keeps Unicode prompt text intact', () => {
    const summary = summarizeWorkflowInputs(args({
      textValues: { '329.text': '雪の中の狐 🦊', '350.text': 'placeholder' },
    }))

    expect(summary.prompts[0].text).toBe('雪の中の狐 🦊')
  })
})
