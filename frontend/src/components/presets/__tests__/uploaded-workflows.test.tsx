/**
 * Presets → Uploaded workflows: upload a ComfyUI workflow JSON, prepare it on
 * Modal (installs its custom nodes and models onto the volume), and find it
 * here and in the ComfyGen workflow picker afterwards. Prepares are followed
 * through the backend's job list, so one started earlier (or from the ComfyGen
 * block) shows up after navigating back.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const filePicker = vi.hoisted(() => ({ next: null as File | null }))
const prepare = vi.hoisted(() => ({
  listPrepareJobs: vi.fn(),
  startPrepare: vi.fn(),
  cancelPrepare: vi.fn(),
  dismissPrepare: vi.fn(),
}))
const settings = vi.hoisted(() => ({
  uninstallPreset: vi.fn(),
  getPresetManifest: vi.fn(),
  refreshInstalledPresets: vi.fn(),
  listInstalledPresets: vi.fn(),
  installPreset: vi.fn(),
  cancelInstall: vi.fn(),
  getInstallProgress: vi.fn(),
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }))

vi.mock('@/lib/file-picker', () => ({
  pickFiles: vi.fn(async () => (filePicker.next ? [filePicker.next] : [])),
}))
vi.mock('@/lib/comfy-gen-prepare', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/comfy-gen-prepare')>()
  return { ...actual, ...prepare }
})
vi.mock('@/lib/settings/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settings/client')>()
  return { ...actual, ...settings }
})
vi.mock('sonner', () => ({ toast: toasts }))

import { UploadedWorkflows } from '../uploaded-workflows'
import { PresetsPageBody } from '../presets-page-body'
import type { PrepareJob } from '@/lib/comfy-gen-prepare'
import type { InstalledPresetSummary } from '@/lib/settings/client'

const UI_WORKFLOW = { nodes: [{ id: 1, type: 'KSampler' }], links: [] }
const API_WORKFLOW = { '1': { class_type: 'KSampler', inputs: { seed: 1 } } }

function job(overrides: Partial<PrepareJob> = {}): PrepareJob {
  return {
    prepare_id: 'p1',
    state: 'running',
    message: 'Installing 2 missing custom node type(s)',
    source_format: 'ui',
    remote_job_id: 'fc-1',
    error: null,
    result: null,
    name: 'krea',
    started_at: Date.now() / 1000 - 75,
    saved_preset_id: null,
    save_error: null,
    ...overrides,
  }
}

const doneResult = {
  source_format: 'ui' as const,
  converted: true,
  installed_nodes: ['ComfyUI-KJNodes'],
  missing_node_types: [],
  downloaded_models: ['qwen_image_vae.safetensors'],
  missing_models: [],
}

function uploaded(overrides: Partial<InstalledPresetSummary> = {}): InstalledPresetSummary {
  return {
    preset_id: 'uploaded-krea',
    version: 'uploaded',
    disk_size_gb: null,
    installed_at: '2026-12-10T10:00:00+00:00',
    updated_at: '2026-12-10T10:00:00+00:00',
    workflows: [{ name: 'krea' }],
    source: 'uploaded',
    prepare: {
      source_format: 'ui',
      prepared_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
      missing_models: [],
      missing_node_types: [],
    },
    ...overrides,
  }
}

function jsonFile(name: string, body: string): File {
  return new File([body], name, { type: 'application/json' })
}

function renderSection(props: Partial<Parameters<typeof UploadedWorkflows>[0]> = {}) {
  const onReload = props.onReload ?? vi.fn(async () => {})
  render(
    <UploadedWorkflows
      workflows={[]}
      status="ready"
      loadError={null}
      onReload={onReload}
      pollMs={10}
      {...props}
    />,
  )
  return { onReload }
}

async function chooseFile(user: ReturnType<typeof userEvent.setup>, file: File, buttonName = 'Upload workflow') {
  filePicker.next = file
  await user.click(screen.getAllByRole('button', { name: buttonName })[0])
}

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  vi.clearAllMocks()
  filePicker.next = null
  prepare.listPrepareJobs.mockResolvedValue([])
  prepare.dismissPrepare.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Uploaded workflows list', () => {
  test('lists each uploaded workflow with when it was prepared', async () => {
    renderSection({ workflows: [uploaded(), uploaded({ preset_id: 'uploaded-wan', workflows: [{ name: 'wan 2.2 i2v' }] })] })

    const list = await screen.findByRole('list', { name: 'Uploaded workflows' })
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => within(li).getByTestId('uploaded-name').textContent)).toEqual(['krea', 'wan 2.2 i2v'])
    expect(within(items[0]).getByText(/Prepared 3h ago/)).toBeInTheDocument()
  })

  test('flags models and node types the prepare could not install', async () => {
    renderSection({
      workflows: [uploaded({
        prepare: {
          source_format: 'ui',
          prepared_at: '2026-12-10T10:00:00+00:00',
          missing_models: ['gone.safetensors', 'lost.gguf'],
          missing_node_types: ['MysteryNode'],
        },
      })],
    })

    expect(await screen.findByText('Not on the volume: gone.safetensors, lost.gguf')).toBeInTheDocument()
    expect(screen.getByText('Node types still missing: MysteryNode')).toBeInTheDocument()
    const row = screen.getByRole('listitem')
    expect(within(row).getByRole('link', { name: 'Models' })).toHaveAttribute('href', '/models')
  })

  test('a workflow with nothing missing offers no download hint', async () => {
    renderSection({ workflows: [uploaded()] })

    await screen.findByRole('list', { name: 'Uploaded workflows' })
    expect(screen.queryByRole('link', { name: 'Models' })).not.toBeInTheDocument()
  })

  test('shows an empty state that offers an upload', async () => {
    renderSection()

    expect(await screen.findByText('No uploaded workflows yet.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Upload workflow' })).toHaveLength(2)
  })

  test('shows a skeleton while the list loads', () => {
    renderSection({ status: 'loading' })

    expect(screen.getByTestId('uploaded-workflows-skeleton')).toBeInTheDocument()
    expect(screen.queryByText('No uploaded workflows yet.')).not.toBeInTheDocument()
  })

  test('shows a load error with a retry, not the empty state', async () => {
    const user = userEvent.setup()
    const { onReload } = renderSection({ status: 'error', loadError: 'HTTP 500' })

    expect(screen.getByText(/Couldn.t load uploaded workflows/)).toBeInTheDocument()
    expect(screen.queryByText('No uploaded workflows yet.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onReload).toHaveBeenCalled()
  })
})

describe('Uploading a workflow', () => {
  test('a chosen UI workflow waits for Prepare on Modal', async () => {
    const user = userEvent.setup()
    renderSection()

    await chooseFile(user, jsonFile('krea-2-turbo-pid.1de03c38c00b.json', JSON.stringify(UI_WORKFLOW)))

    expect(await screen.findByText('krea-2-turbo-pid.1de03c38c00b.json')).toBeInTheDocument()
    expect(screen.getByText(/converts it to API format/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Prepare on Modal' })).toBeInTheDocument()
    expect(prepare.startPrepare).not.toHaveBeenCalled()
  })

  test('an API workflow can be prepared too', async () => {
    const user = userEvent.setup()
    renderSection()

    await chooseFile(user, jsonFile('flow_api.json', JSON.stringify(API_WORKFLOW)))

    expect(await screen.findByText(/installs its custom nodes and models/)).toBeInTheDocument()
    expect(screen.queryByText(/converts it to API format/)).not.toBeInTheDocument()
  })

  test('a file that is not JSON is refused with its name', async () => {
    const user = userEvent.setup()
    renderSection()

    await chooseFile(user, jsonFile('notes.json', '{ not json'))

    expect(await screen.findByText('notes.json is not valid JSON.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Prepare on Modal' })).not.toBeInTheDocument()
  })

  test('JSON that is not a ComfyUI workflow is refused', async () => {
    const user = userEvent.setup()
    renderSection()

    await chooseFile(user, jsonFile('package.json', JSON.stringify({ name: 'x', version: '1.0.0' })))

    expect(await screen.findByText(/package\.json is not a ComfyUI workflow/)).toBeInTheDocument()
  })

  test('the chosen file can be discarded', async () => {
    const user = userEvent.setup()
    renderSection()
    await chooseFile(user, jsonFile('krea.json', JSON.stringify(UI_WORKFLOW)))

    await user.click(await screen.findByRole('button', { name: 'Discard' }))

    expect(screen.queryByRole('button', { name: 'Prepare on Modal' })).not.toBeInTheDocument()
  })
})

describe('Preparing on Modal', () => {
  test('starts a named prepare, follows it, and reloads the list once it is saved', async () => {
    const user = userEvent.setup()
    prepare.startPrepare.mockResolvedValue({ ...job({ message: 'Starting a Modal worker...' }) })
    const { onReload } = renderSection()
    await chooseFile(user, jsonFile('krea.json', JSON.stringify(UI_WORKFLOW)))
    prepare.listPrepareJobs
      .mockResolvedValueOnce([job()])
      .mockResolvedValue([job({ state: 'done', message: 'Workflow prepared', result: doneResult, saved_preset_id: 'uploaded-krea' })])

    await user.click(await screen.findByRole('button', { name: 'Prepare on Modal' }))

    expect(prepare.startPrepare).toHaveBeenCalledWith(UI_WORKFLOW, '', undefined, { name: 'krea.json' })
    expect(await screen.findByText('krea is ready')).toBeInTheDocument()
    expect(screen.getByText(
      'Prepared on Modal: installed 1 custom node pack and downloaded 1 model onto the volume.',
    )).toBeInTheDocument()
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
    expect(toasts.success).toHaveBeenCalledWith('krea is ready in the ComfyGen workflow list')
    expect(screen.queryByRole('button', { name: 'Prepare on Modal' })).not.toBeInTheDocument()
  })

  test('shows progress for a prepare that was started before the page opened', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({ message: 'Downloading missing model 1/2' })])

    renderSection()

    expect(await screen.findByText('Preparing krea on Modal')).toBeInTheDocument()
    expect(screen.getByText(/Downloading missing model 1\/2/)).toBeInTheDocument()
    expect(screen.getByText(/1m 1[45]s/)).toBeInTheDocument()
  })

  test('only follows prepares of uploaded files', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({ name: null, prepare_id: 'p9' })])

    renderSection()

    await waitFor(() => expect(prepare.listPrepareJobs).toHaveBeenCalled())
    expect(screen.queryByText(/Preparing .* on Modal/)).not.toBeInTheDocument()
  })

  test('Cancel stops a running prepare', async () => {
    const user = userEvent.setup()
    prepare.listPrepareJobs.mockResolvedValue([job()])
    prepare.cancelPrepare.mockImplementation(async () => {
      prepare.listPrepareJobs.mockResolvedValue([job({ state: 'cancelled', message: 'Cancelled' })])
      return job({ state: 'cancelled' })
    })
    renderSection()

    await user.click(await screen.findByRole('button', { name: 'Cancel' }))

    expect(prepare.cancelPrepare).toHaveBeenCalledWith('p1')
    expect(await screen.findByText('Preparing krea was cancelled.')).toBeInTheDocument()
  })

  test('a failed prepare shows why and can be tried again with the same file', async () => {
    const user = userEvent.setup()
    prepare.startPrepare.mockResolvedValue(job())
    renderSection()
    await chooseFile(user, jsonFile('krea.json', JSON.stringify(UI_WORKFLOW)))
    prepare.listPrepareJobs.mockResolvedValue([
      job({ state: 'error', error: 'Cannot convert UI workflow because ComfyUI does not expose object_info for: Note' }),
    ])
    await user.click(await screen.findByRole('button', { name: 'Prepare on Modal' }))

    expect(await screen.findByText(/does not expose object_info for: Note/)).toBeInTheDocument()
    expect(screen.getByText('Couldn’t prepare krea')).toBeInTheDocument()
    prepare.startPrepare.mockResolvedValue(job({ prepare_id: 'p2' }))
    prepare.listPrepareJobs.mockResolvedValue([job({ prepare_id: 'p2' })])

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(prepare.startPrepare).toHaveBeenLastCalledWith(UI_WORKFLOW, '', undefined, { name: 'krea.json' })
    expect(prepare.dismissPrepare).toHaveBeenCalledWith('p1')
    expect(await screen.findByText('Preparing krea on Modal')).toBeInTheDocument()
  })

  test('a failure from before the page opened asks for the file again', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({ state: 'error', error: 'git clone failed' })])

    renderSection()

    expect(await screen.findByText('git clone failed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload again' })).toBeInTheDocument()
  })

  test('a prepare the backend refuses to start shows its message', async () => {
    const user = userEvent.setup()
    prepare.startPrepare.mockRejectedValue(new Error('This comfy-gen has no `prepare` command.'))
    renderSection()
    await chooseFile(user, jsonFile('krea.json', JSON.stringify(UI_WORKFLOW)))

    await user.click(await screen.findByRole('button', { name: 'Prepare on Modal' }))

    expect(await screen.findByText('This comfy-gen has no `prepare` command.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Prepare on Modal' })).toBeInTheDocument()
  })

  test('a prepare that worked but could not be saved says so', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({
      state: 'done', result: doneResult, save_error: 'Prepared, but saving the workflow failed: database is locked',
    })])

    renderSection()

    expect(await screen.findByText('Prepared, but saving the workflow failed: database is locked')).toBeInTheDocument()
  })

  test('a prepare that left models missing says so instead of calling it ready', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({
      state: 'done',
      saved_preset_id: 'uploaded-krea',
      result: {
        ...doneResult,
        missing_models: [
          { filename: 'gemma_2_2b_it_elm_bf16.safetensors', class_type: 'CLIPLoader' },
          { filename: 'qwen_image_pid.pth', class_type: 'UNETLoader' },
        ],
      },
    })])

    renderSection({ workflows: [uploaded()] })

    expect(await screen.findByText('krea was prepared, but 2 models are missing')).toBeInTheDocument()
    expect(screen.queryByText('krea is ready')).not.toBeInTheDocument()
    expect(screen.getByText('Not on the volume: gemma_2_2b_it_elm_bf16.safetensors, qwen_image_pid.pth')).toBeInTheDocument()
    const card = screen.getByText('krea was prepared, but 2 models are missing').closest('div[data-prepare-card]') as HTMLElement
    expect(within(card).getByRole('link', { name: 'Models' })).toHaveAttribute('href', '/models')
  })

  test('one missing node type reads in the singular', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({
      state: 'done', saved_preset_id: 'uploaded-krea', result: { ...doneResult, missing_node_types: ['MysteryNode'] },
    })])

    renderSection({ workflows: [uploaded()] })

    expect(await screen.findByText('krea was prepared, but 1 node type is missing')).toBeInTheDocument()
    expect(screen.getAllByText(/Still missing node types: MysteryNode/)).toHaveLength(1)
    // Node types can't be added in Models, so no download hint.
    expect(screen.queryByRole('link', { name: 'Models' })).not.toBeInTheDocument()
  })

  test('a newly saved prepare with missing models warns instead of celebrating', async () => {
    const user = userEvent.setup()
    prepare.startPrepare.mockResolvedValue(job())
    renderSection()
    await chooseFile(user, jsonFile('krea.json', JSON.stringify(UI_WORKFLOW)))
    prepare.listPrepareJobs.mockResolvedValue([job({
      state: 'done', saved_preset_id: 'uploaded-krea',
      result: { ...doneResult, missing_models: [{ filename: 'qwen_image_pid.pth' }] },
    })])

    await user.click(await screen.findByRole('button', { name: 'Prepare on Modal' }))

    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith('krea was saved, but 1 model is missing'))
    expect(toasts.success).not.toHaveBeenCalled()
  })

  test('a finished prepare can be dismissed', async () => {
    const user = userEvent.setup()
    prepare.listPrepareJobs.mockResolvedValue([job({ state: 'done', result: doneResult, saved_preset_id: 'uploaded-krea' })])
    renderSection({ workflows: [uploaded()] })
    await screen.findByText('krea is ready')

    await user.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(prepare.dismissPrepare).toHaveBeenCalledWith('p1')
    await waitFor(() => expect(screen.queryByText('krea is ready')).not.toBeInTheDocument())
  })

  test('a prepare that was already saved before the page opened does not reload or toast again', async () => {
    prepare.listPrepareJobs.mockResolvedValue([job({ state: 'done', result: doneResult, saved_preset_id: 'uploaded-krea' })])

    const { onReload } = renderSection({ workflows: [uploaded()] })

    await screen.findByText('krea is ready')
    expect(onReload).not.toHaveBeenCalled()
    expect(toasts.success).not.toHaveBeenCalled()
  })

  test('the job list failing does not break the section', async () => {
    prepare.listPrepareJobs.mockRejectedValue(new Error('HTTP 404'))

    renderSection({ workflows: [uploaded()] })

    expect(await screen.findByTestId('uploaded-name')).toHaveTextContent('krea')
  })
})

describe('Removing an uploaded workflow', () => {
  test('asks first, then removes it and reloads the list', async () => {
    const user = userEvent.setup()
    let finish: (value: unknown) => void = () => {}
    settings.uninstallPreset.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const { onReload } = renderSection({ workflows: [uploaded()] })

    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/stay on your Modal volume/)).toBeInTheDocument()
    expect(settings.uninstallPreset).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(settings.uninstallPreset).toHaveBeenCalledWith('uploaded-krea')
    expect(await screen.findByRole('button', { name: 'Removing…' })).toBeDisabled()
    finish({ ok: true, preset_id: 'uploaded-krea', deleted_count: 0, errors: [] })
    await waitFor(() => expect(onReload).toHaveBeenCalled())
  })

  test('cancelling the dialog keeps it', async () => {
    const user = userEvent.setup()
    renderSection({ workflows: [uploaded()] })

    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))

    expect(settings.uninstallPreset).not.toHaveBeenCalled()
  })

  test('a failed removal says why', async () => {
    const user = userEvent.setup()
    settings.uninstallPreset.mockRejectedValue(new Error('HTTP 500'))
    renderSection({ workflows: [uploaded()] })

    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByText('Couldn’t remove krea: HTTP 500')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled()
  })
})

describe('Presets page', () => {
  const manifest = {
    schema_version: 1,
    cache: 'fresh',
    fetched_at: 0,
    presets: [{
      id: 'wan-animate', name: 'Wan Animate', version: '0.1.0', description: 'd',
      preset_url: 'u', disk_size_estimate_gb: 10, gpu_tier_hint: 'L40S', comfygen_min_version: '0.1.0', tags: [],
    }],
  }

  beforeEach(() => {
    settings.getPresetManifest.mockResolvedValue(manifest)
    settings.getInstallProgress.mockResolvedValue({ state: 'idle' })
  })

  test('shows uploaded workflows in their own section, not in the registry catalog', async () => {
    settings.listInstalledPresets.mockResolvedValue([
      uploaded(),
      { ...uploaded({ preset_id: 'wan-animate', version: '0.1.0', workflows: [{ name: 'Default' }] }), source: 'registry', prepare: undefined },
    ])

    render(<PresetsPageBody />)

    const list = await screen.findByRole('list', { name: 'Uploaded workflows' })
    expect(within(list).getAllByTestId('uploaded-name').map((el) => el.textContent)).toEqual(['krea'])
    expect(screen.getByText('1 installed')).toBeInTheDocument()
  })

  test('announces each installed-list load so ComfyGen blocks refresh their workflow list', async () => {
    const { subscribeInstalledPresetsChanged } = await import('@/lib/settings/client')
    const heard = vi.fn()
    const stop = subscribeInstalledPresetsChanged(heard)
    settings.listInstalledPresets.mockResolvedValue([uploaded()])
    settings.uninstallPreset.mockResolvedValue({ ok: true, preset_id: 'uploaded-krea', deleted_count: 0, errors: [] })
    const user = userEvent.setup()
    render(<PresetsPageBody />)
    await screen.findByRole('list', { name: 'Uploaded workflows' })
    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    settings.listInstalledPresets.mockResolvedValue([])

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(heard).toHaveBeenCalledTimes(2))
    stop()
  })

  test('a failed installed-list load shows the error in the section', async () => {
    settings.listInstalledPresets.mockRejectedValue(new Error('HTTP 500'))

    render(<PresetsPageBody />)

    expect(await screen.findByText(/Couldn.t load uploaded workflows/)).toBeInTheDocument()
  })
})
