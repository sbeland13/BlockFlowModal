/**
 * Tests for the pure helpers in the loras client (sgs-ui-eqc.2).
 * HTTP wrappers are exercised via the page-body integration tests.
 */
import { describe, expect, test } from 'vitest'

import { detectUrlSource, formatBytes, parseCivitaiInput } from './client'

describe('parseCivitaiInput', () => {
  test('extracts versionId from full civitai URL', () => {
    expect(parseCivitaiInput('https://civitai.com/models/12345?modelVersionId=67890'))
      .toEqual({ versionId: 67890 })
  })

  test('returns needsLatest for model-only URL', () => {
    expect(parseCivitaiInput('https://civitai.com/models/12345'))
      .toEqual({ modelId: 12345, needsLatest: true })
  })

  test('model URL with slug suffix still resolves', () => {
    expect(parseCivitaiInput('https://civitai.com/models/12345/my-lora'))
      .toEqual({ modelId: 12345, needsLatest: true })
  })

  test('bare integer treated as versionId', () => {
    expect(parseCivitaiInput('67890')).toEqual({ versionId: 67890 })
  })

  test('rejects non-civitai host', () => {
    expect(parseCivitaiInput('https://example.com/models/1')).toBeNull()
  })

  test('rejects huggingface URL (handled by URL source)', () => {
    expect(parseCivitaiInput('https://huggingface.co/foo/bar')).toBeNull()
  })

  test('rejects empty', () => {
    expect(parseCivitaiInput('')).toBeNull()
    expect(parseCivitaiInput('   ')).toBeNull()
  })

  test('rejects non-integer model id', () => {
    expect(parseCivitaiInput('https://civitai.com/models/abc')).toBeNull()
  })

  test('rejects zero and negative', () => {
    expect(parseCivitaiInput('0')).toBeNull()
    expect(parseCivitaiInput('-5')).toBeNull()
  })
})

describe('detectUrlSource', () => {
  test('huggingface URL → hf', () => {
    expect(detectUrlSource('https://huggingface.co/foo/bar/resolve/main/a.safetensors')).toBe('hf')
  })

  test('non-huggingface URL → url', () => {
    expect(detectUrlSource('https://example.com/a.safetensors')).toBe('url')
  })

  test('invalid URL → url', () => {
    expect(detectUrlSource('not a url')).toBe('url')
  })
})

describe('formatBytes', () => {
  test('null/undefined → em-dash', () => {
    expect(formatBytes(null)).toBe('—')
  })

  test('formats KB / MB / GB', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB')
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.00 GB')
  })
})

describe('parseCivitaiInput across CivitAI domains and link shapes', () => {
  test.each([
    'https://civitai.red/models/12345?modelVersionId=67890',
    'https://www.civitai.green/models/12345?modelVersionId=67890',
    'https://www.civitai.com/models/12345?modelVersionId=67890',
  ])('reads the version from a model page on %s', (url) => {
    expect(parseCivitaiInput(url)).toEqual({ versionId: 67890 })
  })

  test('a download link names the version and the file', () => {
    expect(parseCivitaiInput('https://civitai.red/api/download/models/3191538?fileId=3072276'))
      .toEqual({ versionId: 3191538, fileId: 3072276 })
  })

  test.each([
    'https://civitai.com/api/download/models/67890',
    'https://civitai.green/api/download/models/67890?type=Model&format=SafeTensor',
    'https://civitai.com/api/v1/model-versions/67890',
  ])('a version link without a file id: %s', (url) => {
    expect(parseCivitaiInput(url)).toEqual({ versionId: 67890 })
  })

  test.each([
    'https://notcivitai.com/models/12345?modelVersionId=67890',
    'https://civitai.com.example.org/models/12345?modelVersionId=67890',
    'https://civitai.red/api/download/models/abc',
    'https://civitai.red/api/download/models/0',
    'https://civitai.red/api/download/models/67890?fileId=x',
  ])('rejects look-alike hosts and bad ids: %s', (url) => {
    expect(parseCivitaiInput(url)).toBeNull()
  })
})
