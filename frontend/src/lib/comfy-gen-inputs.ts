import type { TextOverrideInfo } from './comfygen-overrides'

/**
 * What a ComfyGen workflow takes, and where each input currently comes from.
 *
 * Drives the Inputs summary at the top of the ComfyGen block. Image and video
 * load nodes are required (the run throws without an upstream source); prompt
 * fields carry the workflow's own text by default and can be typed or fed by
 * an upstream Prompt Writer, which only happens once a field opts in.
 */

export interface WriterOption {
  value: string
  label: string
}

export interface MediaProducer {
  blockId: string
  blockLabel: string
}

export type PromptSource = 'workflow' | 'typed' | 'upstream' | 'upstream-missing'

export interface PromptFieldSummary {
  key: string
  label: string
  source: PromptSource
  /** The Prompt Writer feeding the field, for source 'upstream'. */
  sourceLabel?: string
  /** Text the field will send: typed or workflow text, or the writer's latest output. */
  text: string
}

export type MediaKind = 'image' | 'video'

export interface MediaInputSummary {
  kind: MediaKind
  nodeCount: number
  sourceCount: number
  /** The closest upstream producer, which is the one used by default. */
  sourceLabel?: string
}

export interface WorkflowInputsSummary {
  prompts: PromptFieldSummary[]
  media: MediaInputSummary[]
  /** Closest upstream Prompt Writer, offered while some field does not use one. */
  suggestedWriter?: WriterOption
  /** Required inputs that are missing, plus empty or orphaned prompts. */
  attention: number
}

export interface SummarizeArgs {
  textOverrides: TextOverrideInfo[]
  textValues: Record<string, string>
  textUpstreamFlags: Record<string, boolean>
  /** The writer feeding a field, or undefined when none is available. */
  fieldSource: (key: string) => string | undefined
  /** Upstream Prompt Writers, closest last. */
  writers: WriterOption[]
  writerText: Map<string, string>
  mediaMappings: Array<{ portKind: MediaKind }>
  /** Upstream producers per media kind, closest last. */
  mediaProducers: Record<MediaKind, MediaProducer[]>
}

const DEFAULT_PROMPT_TITLE = 'CLIP Text Encode (Prompt)'
const FALLBACK_TITLE_RE = /^Prompt #\S+$/

export function fieldKey(to: Pick<TextOverrideInfo, 'node_id' | 'input_name'>): string {
  return `${to.node_id}.${to.input_name}`
}

/** True for titles nobody chose: ComfyUI's default and the parser's fallback. */
export function isGenericPromptLabel(label: string | undefined): boolean {
  // Older saved sessions can hold fields without a label.
  const trimmed = (label ?? '').trim()
  return trimmed === '' || trimmed === DEFAULT_PROMPT_TITLE || FALLBACK_TITLE_RE.test(trimmed)
}

export function promptGroupLabel(label: string | undefined, count: number): string {
  if (label && !isGenericPromptLabel(label)) return label
  return count > 1 ? 'Prompts' : 'Prompt'
}

/** Display label per field: generic titles become "Prompt", duplicates get their node. */
export function promptFieldLabels(textOverrides: TextOverrideInfo[]): Record<string, string> {
  const base = textOverrides.map((to) => {
    const name = isGenericPromptLabel(to.label) ? 'Prompt' : to.label
    return to.field_name ? `${name} · ${to.field_name}` : name
  })
  const counts = new Map<string, number>()
  for (const name of base) counts.set(name, (counts.get(name) ?? 0) + 1)

  const labels: Record<string, string> = {}
  textOverrides.forEach((to, i) => {
    labels[fieldKey(to)] = (counts.get(base[i]) ?? 0) > 1 ? `${base[i]} (node ${to.node_id})` : base[i]
  })
  return labels
}

export function summarizeWorkflowInputs(args: SummarizeArgs): WorkflowInputsSummary {
  const labels = promptFieldLabels(args.textOverrides)
  let attention = 0

  const prompts = args.textOverrides.map((to): PromptFieldSummary => {
    const key = fieldKey(to)
    const label = labels[key]
    if (args.textUpstreamFlags[key]) {
      const writerId = args.fieldSource(key)
      const writer = args.writers.find((w) => w.value === writerId)
      if (!writer) {
        attention++
        return { key, label, source: 'upstream-missing', text: '' }
      }
      return { key, label, source: 'upstream', sourceLabel: writer.label, text: args.writerText.get(writer.value) ?? '' }
    }
    const value = args.textValues[key]
    const typed = value !== undefined && value !== to.current_value
    const text = (typed ? value : to.current_value).trim()
    if (!text) attention++
    return { key, label, source: typed ? 'typed' : 'workflow', text }
  })

  const media: MediaInputSummary[] = []
  for (const kind of ['image', 'video'] as const) {
    const nodeCount = args.mediaMappings.filter((m) => m.portKind === kind).length
    if (nodeCount === 0) continue
    const producers = args.mediaProducers[kind]
    if (producers.length === 0) attention++
    media.push({ kind, nodeCount, sourceCount: producers.length, sourceLabel: producers[producers.length - 1]?.blockLabel })
  }

  const closestWriter = args.writers[args.writers.length - 1]
  const suggestedWriter = closestWriter && prompts.some((p) => p.source !== 'upstream') ? closestWriter : undefined

  return { prompts, media, suggestedWriter, attention }
}
