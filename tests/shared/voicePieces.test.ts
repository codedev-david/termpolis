import { describe, it, expect } from 'vitest'
import { FIRST_PIECE_MAX, PIECE_LIMITS, splitPieces } from '../../src/shared/voice/pieces'
import { MAX_SPEAK_CHARS, VOICE_SPEAKER, parseSpeakArgs } from '../../src/shared/voice/protocol'

const sentence = (n: number): string => `Sentence number ${'x'.repeat(n)} ends here.`

describe('splitPieces', () => {
  it('gives nothing for empty text', () => {
    expect(splitPieces('')).toEqual([])
    expect(splitPieces('   ')).toEqual([])
  })
  it('keeps one short sentence as one piece', () => {
    expect(splitPieces('Hello there.')).toEqual(['Hello there.'])
  })
  it('makes the first piece one sentence, so the first word comes quickly', () => {
    const pieces = splitPieces('First one. Second one. Third one.')
    expect(pieces[0]).toBe('First one.')
    expect(pieces[1]).toBe('Second one. Third one.')
  })
  it('groups later sentences up to the piece limit', () => {
    const text = ['Go.', ...Array.from({ length: 12 }, (_, i) => `This is sentence ${'a'.repeat(30)} ${i}.`)].join(' ')
    const pieces = splitPieces(text)
    expect(pieces[0]).toBe('Go.')
    expect(pieces[1].length).toBeLessThanOrEqual(PIECE_LIMITS[0])
    for (const p of pieces.slice(2)) expect(p.length).toBeLessThanOrEqual(PIECE_LIMITS[1])
    expect(pieces.join(' ')).toBe(text)
  })
  it('uses the longer limit from the third piece on', () => {
    const body = (c: string): string => `${c.repeat(100)} ${c.repeat(50)}.`
    const pieces = splitPieces(['One.', body('a'), body('b'), body('c'), body('d')].join(' '))
    expect(pieces.length).toBeGreaterThanOrEqual(3)
    for (const p of pieces.slice(2)) expect(p.length).toBeLessThanOrEqual(PIECE_LIMITS[1])
  })
  it('cuts a long sentence at a comma, else at a space, else in the middle of a word', () => {
    const comma = `${'a'.repeat(60)}, ${'b'.repeat(60)}, ${'c'.repeat(60)}.`
    const cutAtComma = splitPieces(comma)
    expect(cutAtComma[0].endsWith(',')).toBe(true)
    expect(cutAtComma.every((p) => p.length <= FIRST_PIECE_MAX || p.length <= PIECE_LIMITS[0])).toBe(true)

    const spaces = Array.from({ length: 40 }, () => 'word').join(' ') + '.'
    const cutAtSpace = splitPieces(spaces)
    expect(cutAtSpace.length).toBeGreaterThan(1)
    expect(cutAtSpace.join(' ')).toBe(spaces)

    const solid = 'z'.repeat(400)
    const hard = splitPieces(solid)
    expect(hard.join('').replace(/ /g, '')).toBe(solid)
    expect(hard[0].length).toBe(FIRST_PIECE_MAX)
  })
  it('keeps every word', () => {
    const text = Array.from({ length: 30 }, (_, i) => sentence(i)).join(' ')
    expect(splitPieces(text).join(' ')).toBe(text)
  })
})

describe('parseSpeakArgs', () => {
  it('accepts a request and defaults to the female voice', () => {
    expect(parseSpeakArgs({ id: 3, text: 'Hello' })).toEqual({ id: 3, text: 'Hello', voice: 'female' })
    expect(parseSpeakArgs({ id: 1, text: 'Hello', voice: 'male' })).toEqual({ id: 1, text: 'Hello', voice: 'male' })
    expect(parseSpeakArgs({ id: 1, text: 'Hello', voice: 'robot' })?.voice).toBe('female')
  })
  it('cuts a very long text', () => {
    expect(parseSpeakArgs({ id: 1, text: 'a'.repeat(MAX_SPEAK_CHARS + 50) })?.text.length).toBe(MAX_SPEAK_CHARS)
  })
  it.each([
    [null],
    ['text'],
    [{ id: 0, text: 'x' }],
    [{ id: -2, text: 'x' }],
    [{ id: 1.5, text: 'x' }],
    [{ id: '1', text: 'x' }],
    [{ id: 1, text: '   ' }],
    [{ id: 1, text: 5 }],
    [{ id: 1 }],
  ])('refuses %j', (args) => {
    expect(parseSpeakArgs(args)).toBeNull()
  })
  it('knows the two speakers', () => {
    expect(VOICE_SPEAKER).toEqual({ female: 4, male: 3 })
  })
})
