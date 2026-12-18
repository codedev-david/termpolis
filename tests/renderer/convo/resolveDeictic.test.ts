import { describe, it, expect } from 'vitest'
import { resolveDeictic, nameOfPart, POINT_FIRST } from '../../../src/renderer/src/lib/convo/resolveDeictic'
import type { WorldDoc } from '../../../src/shared/world/types'

const doc = {
  buildings: [{ id: 'b1', name: 'Auth service' }, { id: 'b2', name: 'Billing' }],
  externals: [{ id: 'x1', name: 'Stripe' }],
  districts: [{ id: 'd1', name: 'Backend' }, { id: 'd2' }],
  edges: [{ id: 'e1', from: 'b1', to: 'x1' }]
} as unknown as WorldDoc

describe('nameOfPart', () => {
  it('names buildings, externals, districts and edges, and falls back to the id', () => {
    expect(nameOfPart(doc, 'b1')).toBe('Auth service')
    expect(nameOfPart(doc, 'x1')).toBe('Stripe')
    expect(nameOfPart(doc, 'd1')).toBe('Backend')
    expect(nameOfPart(doc, 'e1')).toBe('Auth service to Stripe')
    expect(nameOfPart(doc, 'd2')).toBe('d2')
    expect(nameOfPart(doc, 'zzz')).toBe('zzz')
    expect(nameOfPart(null, 'b1')).toBe('b1')
    expect(nameOfPart(undefined, 'b1')).toBe('b1')
  })
})

describe('resolveDeictic', () => {
  it('passes a question that points at nothing', () => {
    expect(resolveDeictic('How many buildings are there?', ['b1'], doc)).toEqual({ kind: 'pass' })
    expect(resolveDeictic('   ', ['b1'], doc)).toEqual({ kind: 'pass' })
  })
  it('passes "this repo" and the like: not a pointed part', () => {
    expect(resolveDeictic('What is this repo for?', ['b1'], doc)).toEqual({ kind: 'pass' })
    expect(resolveDeictic('Is that file used?', [], doc)).toEqual({ kind: 'pass' })
  })
  it('"what is this?" becomes the selected building by name', () => {
    expect(resolveDeictic('What is this?', ['b1'], doc)).toEqual({ kind: 'resolved', question: 'What is "Auth service"?', name: 'Auth service' })
  })
  it('"what does this connect to?" and "what is this building?"', () => {
    expect(resolveDeictic('What does this connect to?', ['b2'], doc)).toMatchObject({ kind: 'resolved', question: 'What does "Billing" connect to?' })
    expect(resolveDeictic('What is this building?', ['b2'], doc)).toMatchObject({ question: 'What is "Billing"?' })
  })
  it('"here" reads as "at", and "it" after a verb is the part', () => {
    expect(resolveDeictic('What happens here?', ['b1'], doc)).toMatchObject({ question: 'What happens at "Auth service"?' })
    expect(resolveDeictic('What does it call?', ['b1'], doc)).toMatchObject({ kind: 'resolved' })
    expect(resolveDeictic('Tell me about it', ['b1'], doc)).toMatchObject({ question: 'Tell me about "Auth service"' })
  })
  it('asks the person to point first when nothing is selected', () => {
    expect(resolveDeictic('What is this?', [], doc)).toEqual({ kind: 'needs-target' })
    expect(POINT_FIRST).toContain('Click a building')
  })
  it('uses the first selected part, and an id when the world is unknown', () => {
    expect(resolveDeictic('What is this?', ['b2', 'b1'], doc)).toMatchObject({ name: 'Billing' })
    expect(resolveDeictic('What is this?', ['q9'])).toMatchObject({ name: 'q9' })
  })
})
