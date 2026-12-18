// The computer going away from the person: the screen is locked, or it sleeps. Lumopolis's microphone closes on both
// ("Hey Lumo" never listens to an empty room or a locked screen), and opens again on the way back only if the page asks.
// Takes the `powerMonitor` as a parameter so this module never imports Electron and the tests pass a fake.

export interface PowerEvents {
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', listener: () => void): unknown
}

/** `away` when the screen locks or the computer suspends; `back` when it unlocks or resumes. Returns whether it is away now. */
export function watchScreenLock(power: PowerEvents, away: () => void, back: () => void): () => boolean {
  // Locked and asleep are separate: a computer that wakes to the lock screen is still away.
  let locked = false
  let asleep = false
  const settle = (): void => { if (locked || asleep) away(); else back() }
  power.on('lock-screen', () => { locked = true; settle() })
  power.on('unlock-screen', () => { locked = false; settle() })
  power.on('suspend', () => { asleep = true; settle() })
  power.on('resume', () => { asleep = false; settle() })
  return () => locked || asleep
}
