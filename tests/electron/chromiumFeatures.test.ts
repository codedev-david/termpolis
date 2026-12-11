import { describe, it, expect } from 'vitest'
import { disabledChromiumFeatures } from '../../src/main/chromiumFeatures'
import { gpuPolicy } from '../../src/main/gpuPolicy'

const env = (o: Record<string, string> = {}) => o as NodeJS.ProcessEnv
const VAAPI = ['VaapiVideoDecoder', 'VaapiVideoEncoder', 'AcceleratedVideoDecoder', 'AcceleratedVideoEncoder']

describe('disabledChromiumFeatures: the one --disable-features value', () => {
  it('turns off the deferral of timer tasks after input on every platform (OF-41: an echo never waits for a frame)', () => {
    for (const plat of ['win32', 'darwin', 'linux']) {
      expect(disabledChromiumFeatures(gpuPolicy(plat, env())).split(',')).toContain('DeferRendererTasksAfterInput')
    }
  })

  it('off Linux it is that feature alone', () => {
    expect(disabledChromiumFeatures(gpuPolicy('darwin', env()))).toBe('DeferRendererTasksAfterInput')
    expect(disabledChromiumFeatures(gpuPolicy('win32', env({ TERMPOLIS_DISABLE_GPU: '1' })))).toBe('DeferRendererTasksAfterInput')
  })

  it('on Linux both VAAPI spellings go in the same value (a second --disable-features switch would replace the first)', () => {
    expect(disabledChromiumFeatures(gpuPolicy('linux', env()))).toBe([...VAAPI, 'DeferRendererTasksAfterInput'].join(','))
  })

  it('names each feature once', () => {
    const names = disabledChromiumFeatures(gpuPolicy('linux', env())).split(',')
    expect(new Set(names).size).toBe(names.length)
  })
})
