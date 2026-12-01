/** MONO_FONT is fixed when the module loads, so each case loads a fresh copy of
 *  it with the platform set first, in the same isolated module registry. */
function monoFontOn(os: string): string {
  let font = ''
  jest.isolateModules(() => {
    const { Platform } = require('react-native') as { Platform: { OS: string } }
    Platform.OS = os
    font = (require('../src/components/monoFont') as { MONO_FONT: string }).MONO_FONT
  })
  return font
}

describe('MONO_FONT', () => {
  it('is Menlo on iOS, which has no font named monospace', () => {
    expect(monoFontOn('ios')).toBe('Menlo')
  })

  it('is monospace on Android, where that family exists', () => {
    expect(monoFontOn('android')).toBe('monospace')
  })
})
