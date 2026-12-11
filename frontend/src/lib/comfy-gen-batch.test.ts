import { describe, expect, test } from 'vitest'
import { splitBatch } from './comfy-gen-batch'

describe('splitBatch', () => {
  test('one worker takes every item, in order', () => {
    expect(splitBatch(4, 1)).toEqual([[0, 1, 2, 3]])
  })

  test('items are spread so worker loads differ by at most one', () => {
    expect(splitBatch(4, 3)).toEqual([[0, 1], [2], [3]])
    expect(splitBatch(5, 2)).toEqual([[0, 1, 2], [3, 4]])
  })

  test('never uses more workers than items', () => {
    expect(splitBatch(2, 8)).toEqual([[0], [1]])
  })

  test('nothing to run means no workers', () => {
    expect(splitBatch(0, 3)).toEqual([])
  })

  test('a worker count below one or not a whole number is treated as one', () => {
    expect(splitBatch(3, 0)).toEqual([[0, 1, 2]])
    expect(splitBatch(3, Number.NaN)).toEqual([[0, 1, 2]])
    expect(splitBatch(3, 2.7)).toEqual([[0, 1], [2]])
  })
})
