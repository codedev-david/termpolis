/** The phone app's storage module (mobile/src/storage/identity.ts) imports this
 *  React Native package. The browser build only ever imports TYPES from that
 *  file, so the import is erased and the package is never loaded; this stand-in
 *  lets the type checker follow it without installing React Native. */
declare module 'expo-secure-store' {
  export const WHEN_UNLOCKED_THIS_DEVICE_ONLY: number
  export function getItemAsync(key: string, options?: unknown): Promise<string | null>
  export function setItemAsync(key: string, value: string, options?: unknown): Promise<void>
  export function deleteItemAsync(key: string, options?: unknown): Promise<void>
}
