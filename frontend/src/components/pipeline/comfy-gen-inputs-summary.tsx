'use client'

import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import type {
  MediaInputSummary,
  MediaKind,
  PromptFieldSummary,
  WorkflowInputsSummary,
  WriterOption,
} from '@/lib/comfy-gen-inputs'

interface ComfyGenInputsSummaryProps {
  summary: WorkflowInputsSummary
  onEditPrompts: () => void
  onUseWriter: (writer: WriterOption) => void
  onAddWriter: () => void
  onAddMedia: (kind: MediaKind) => void
}

const MEDIA_LABEL: Record<MediaKind, string> = { image: 'Image', video: 'Video' }
const MEDIA_ADD_LABEL: Record<MediaKind, string> = { image: 'Add Upload Image', video: 'Add Video Loader' }

function promptStatus(prompts: PromptFieldSummary[]): string {
  const first = prompts[0]
  if (prompts.every((p) => p.source === 'upstream' && p.sourceLabel === first.sourceLabel)) {
    return `From ${first.sourceLabel}`
  }
  if (prompts.every((p) => p.source === 'workflow')) {
    return prompts.every((p) => p.text === first.text) && first.text
      ? `Workflow text: “${first.text}”`
      : 'Workflow text'
  }
  if (prompts.every((p) => p.source === 'typed')) return 'Typed here'

  const count = (source: PromptFieldSummary['source']) => prompts.filter((p) => p.source === source).length
  const parts: string[] = []
  if (count('upstream')) parts.push(`${count('upstream')} from a Prompt Writer`)
  if (count('typed')) parts.push(`${count('typed')} typed`)
  if (count('workflow')) parts.push(`${count('workflow')} workflow text`)
  if (count('upstream-missing')) parts.push(`${count('upstream-missing')} without a source`)
  return parts.join(', ')
}

function promptWarnings(summary: WorkflowInputsSummary): string[] {
  const warnings: string[] = []
  for (const p of summary.prompts) {
    if (p.source === 'upstream-missing') warnings.push(`${p.label} lost its Prompt Writer`)
    else if (p.source !== 'upstream' && !p.text) warnings.push(`${p.label} is empty`)
  }
  if (summary.suggestedWriter && !summary.prompts.some((p) => p.source === 'upstream')) {
    warnings.push(`${summary.suggestedWriter.label} is connected but not used`)
  }
  return warnings
}

function mediaStatus(m: MediaInputSummary): string {
  const more = m.sourceCount > 1 ? ` (+${m.sourceCount - 1} more)` : ''
  return `From ${m.sourceLabel}${more}`
}

export function ComfyGenInputsSummary({
  summary,
  onEditPrompts,
  onUseWriter,
  onAddWriter,
  onAddMedia,
}: ComfyGenInputsSummaryProps) {
  const { prompts, media, suggestedWriter, attention } = summary
  if (prompts.length === 0 && media.length === 0) return null

  const warnings = promptWarnings(summary)
  const hasWriterInUse = prompts.some((p) => p.source === 'upstream')

  return (
    <div className="space-y-2 rounded border border-border/60 bg-muted/10 p-2" data-testid="comfy-gen-inputs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">Inputs</span>
        {attention > 0 ? (
          <StatusBadge variant="warning">{attention} {attention === 1 ? 'needs' : 'need'} attention</StatusBadge>
        ) : (
          <StatusBadge variant="success">Ready</StatusBadge>
        )}
      </div>

      {media.map((m) => (
        <div key={m.kind} className="flex items-center justify-between gap-2" data-testid={`comfy-gen-input-${m.kind}`}>
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <span className="text-xs">
                {MEDIA_LABEL[m.kind]}{m.nodeCount > 1 ? ` · ${m.nodeCount} nodes` : ''}
              </span>
              <span className="rounded border border-border/60 px-1 text-3xs text-muted-foreground">Required</span>
            </div>
            {m.sourceCount > 0 ? (
              <p className="truncate text-2xs text-muted-foreground">{mediaStatus(m)}</p>
            ) : (
              <p className="text-2xs text-destructive">Missing</p>
            )}
          </div>
          {m.sourceCount === 0 && (
            <Button variant="outline" size="xs" className="shrink-0" onClick={() => onAddMedia(m.kind)}>
              {MEDIA_ADD_LABEL[m.kind]}
            </Button>
          )}
        </div>
      ))}

      {prompts.length > 0 && (
        <div className="space-y-1" data-testid="comfy-gen-input-prompt">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <span className="text-xs">
                {prompts.length > 1 ? `Prompt · ${prompts.length} fields` : 'Prompt'}
              </span>
              <p className="truncate text-2xs text-muted-foreground">{promptStatus(prompts)}</p>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1">
              <Button variant="outline" size="xs" onClick={onEditPrompts}>Edit prompts</Button>
              {suggestedWriter ? (
                <Button variant="outline" size="xs" onClick={() => onUseWriter(suggestedWriter)}>
                  Use Prompt Writer
                </Button>
              ) : !hasWriterInUse && (
                <Button variant="outline" size="xs" onClick={onAddWriter}>Add Prompt Writer</Button>
              )}
            </div>
          </div>
          {warnings.map((w) => (
            <p key={w} className="text-2xs text-warning">{w}</p>
          ))}
        </div>
      )}
    </div>
  )
}
