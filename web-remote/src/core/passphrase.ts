/** The shortest passphrase that can lock the keys held in this browser. The
 *  passphrase is the only thing between a copy of the browser's storage and the
 *  pairing keys, and the key stretching only slows guessing, so a short one is
 *  not accepted. A few ordinary words clear it easily. */
export const MIN_PASSPHRASE_LENGTH = 10

/** Why a new passphrase is not acceptable, or null when it is. */
export function checkNewPassphrase(passphrase: string, confirmation: string): string | null {
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A few ordinary words work well.`
  }
  if (passphrase !== confirmation) return 'The two passphrases do not match.'
  return null
}
