import { describe, it, expect } from 'vitest'
import { parsePageRange } from './pageRange.js'

describe('parsePageRange', () => {
  it('parses mixed single pages and ranges', () => {
    const result = parsePageRange('1-3,5,8-10', 10)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([1, 2, 3, 5, 8, 9, 10])
  })

  it('treats empty string as "all pages"', () => {
    const result = parsePageRange('', 5)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([1, 2, 3, 4, 5])
  })

  it('treats undefined as "all pages"', () => {
    const result = parsePageRange(undefined, 3)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([1, 2, 3])
  })

  it('treats whitespace-only string as "all pages"', () => {
    const result = parsePageRange('   ', 4)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([1, 2, 3, 4])
  })

  it('rejects reversed ranges (start > end)', () => {
    const result = parsePageRange('3-1', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/開始が終了より大きく/)
  })

  it('rejects page 0', () => {
    const result = parsePageRange('0', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/1以上/)
  })

  it('rejects pages beyond totalPages', () => {
    const result = parsePageRange('6', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/総ページ数/)
  })

  it('rejects non-numeric input', () => {
    const result = parsePageRange('abc', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/形式が正しくありません/)
  })

  it('rejects empty items from stray commas', () => {
    const result = parsePageRange('1,,2', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/空の項目/)
  })

  it('rejects trailing comma', () => {
    const result = parsePageRange('1,2,', 5)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/空の項目/)
  })

  it('allows whitespace around numbers and hyphens', () => {
    const result = parsePageRange(' 1 - 3 , 5 ', 5)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([1, 2, 3, 5])
  })

  it('allows duplicate/out-of-order pages intentionally', () => {
    const result = parsePageRange('5,1-3', 5)
    expect(result.error).toBeNull()
    expect(result.pages).toEqual([5, 1, 2, 3])
  })

  it('rejects invalid totalPages', () => {
    const result = parsePageRange('1', 0)
    expect(result.pages).toBeNull()
    expect(result.error).toMatch(/総ページ数が不正/)
  })
})
