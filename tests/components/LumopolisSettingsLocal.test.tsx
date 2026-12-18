import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { LumopolisSettings } from '../../src/renderer/src/components/SettingsPane/LumopolisSettings'
import { BRAIN_CREDIT } from '../../src/shared/brain/config'

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) })
const toggle = () => screen.getByTestId('settings-world-local-toggle')

function api(local: boolean | undefined, installed: boolean | 'fails', setOk = true) {
  const brainRelease = vi.fn(async () => ({ success: true, data: true }))
  ;(window as any).termpolis = {
    worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, ...(local === undefined ? {} : { worldAnswerLocal: local }) } })),
    worldSettingsSet: vi.fn(async (patch: Record<string, unknown>) => (setOk ? { success: true, data: { worldLabelling: true, ...patch } } : { success: false, error: 'x' })),
    brainStatus: vi.fn(async () => (installed === 'fails' ? { success: false, error: 'x' } : { success: true, data: { state: 'off', installed } })),
    brainRelease,
  }
  return { brainRelease }
}
afterEach(() => { delete (window as any).termpolis })

describe('LumopolisSettings: answer on this computer', () => {
  it('is on by default, says it stays on this computer, and credits the model', async () => {
    api(undefined, true)
    render(<LumopolisSettings />)
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText(/stays\s+on this computer: nothing is sent anywhere/)).toBeInTheDocument()
    expect(screen.getByTestId('lumopolis-local-credit')).toHaveTextContent(BRAIN_CREDIT)
    expect(BRAIN_CREDIT).toMatch(/Apache/)
    expect(screen.queryByTestId('lumopolis-local-missing')).toBeNull()
  })
  it('reads an off setting, and says plainly when the model is not part of this copy', async () => {
    api(false, false)
    render(<LumopolisSettings />)
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('lumopolis-local-missing')).toHaveTextContent('not part of this copy')
  })
  it('turning it off writes the change and ends the model; turning it on writes it and starts nothing', async () => {
    const { brainRelease } = api(true, true)
    render(<LumopolisSettings />)
    await settle()
    fireEvent.click(toggle())
    await settle()
    expect((window as any).termpolis.worldSettingsSet).toHaveBeenLastCalledWith({ worldAnswerLocal: false })
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(brainRelease).toHaveBeenCalledTimes(1)
    fireEvent.click(toggle())
    await settle()
    expect((window as any).termpolis.worldSettingsSet).toHaveBeenLastCalledWith({ worldAnswerLocal: true })
    expect(brainRelease).toHaveBeenCalledTimes(1)
  })
  it('puts the switch back and says so when the change did not go through', async () => {
    api(true, true, false)
    render(<LumopolisSettings />)
    await settle()
    fireEvent.click(toggle())
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText(/couldn't change that setting/)).toBeInTheDocument()
  })
  it('works when the status cannot be read or the release is missing', async () => {
    const { brainRelease } = api(true, 'fails')
    render(<LumopolisSettings />)
    await settle()
    expect(screen.queryByTestId('lumopolis-local-missing')).toBeNull()
    brainRelease.mockRejectedValue(new Error('x'))
    fireEvent.click(toggle())
    await settle()
    delete (window as any).termpolis.brainRelease
    delete (window as any).termpolis.brainStatus
    fireEvent.click(toggle())
    fireEvent.click(toggle())
    await settle()
  })
})
