import { Platform } from 'react-native'

/**
 * The fixed-width font for terminal output and anything else that must line up
 * in columns.
 *
 * `monospace` is a font family only on Android. iOS has no font by that name,
 * and React Native falls back to the proportional system font without an error,
 * so on an iPhone every terminal row was drawn in San Francisco: spaces and
 * box-drawing characters took different widths and Claude Code's input box,
 * status line and tables came out ragged. Menlo ships with every iOS version
 * the app supports and covers the box-drawing block.
 */
export const MONO_FONT: string = Platform.OS === 'ios' ? 'Menlo' : 'monospace'
