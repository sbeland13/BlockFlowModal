/**
 * wizardPreflight() normalizes the backend preflight body. It must keep
 * `attach_ready` so Modal-only setups (no RunPod key) can reach the wizard's
 * attach path; components mock this function, so cover it at the fetch edge.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'

import { wizardPreflight } from '../client'

function stubPreflightResponse(body: unknown) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const R2_VALID = { status: 'valid', validated_at: '2026-12-08T00:00:00Z', error: null, required: true }
const RUNPOD_MISSING = { status: 'credentials_missing', validated_at: null, error: null, required: true }

afterEach(() => vi.unstubAllGlobals())

describe('wizardPreflight', () => {
  test('keeps attach_ready from a Modal-only backend response', async () => {
    const fetchMock = stubPreflightResponse({
      ready: false,
      attach_ready: true,
      missing: ['runpod_api_key'],
      services: { runpod: RUNPOD_MISSING, r2: R2_VALID },
    })

    const preflight = await wizardPreflight()

    expect(fetchMock).toHaveBeenCalledWith('/api/wizard/comfygen/preflight', { method: 'GET' })
    expect(preflight).toEqual({
      ready: false,
      attach_ready: true,
      missing: ['runpod_api_key'],
      services: { runpod: RUNPOD_MISSING, r2: R2_VALID },
    })
  })

  test('keeps attach_ready false when storage is not validated', async () => {
    stubPreflightResponse({ ready: false, attach_ready: false, missing: ['r2_bucket'], services: {} })

    expect((await wizardPreflight()).attach_ready).toBe(false)
  })

  test('older backends without attach_ready fall back to ready-only gating', async () => {
    stubPreflightResponse({ ready: true })

    expect(await wizardPreflight()).toEqual({ ready: true, attach_ready: false, missing: [], services: {} })
  })
})
