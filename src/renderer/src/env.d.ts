/// <reference types="vite/client" />

declare module 'monaco-editor/editor/browser/config/fontMeasurements.js' {
  export const FontMeasurements: {
    _createRequest(chr: string, ...rest: unknown[]): unknown
    readFontInfo(targetWindow: Window, font: object): { spaceWidth: number; middotWidth: number; wsmiddotWidth: number; canUseHalfwidthRightwardsArrow: boolean }
    clearAllFontInfos(): void
  }
}
