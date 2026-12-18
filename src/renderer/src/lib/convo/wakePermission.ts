// "Hey Lumo": the words shown before the microphone is first used, and the one-time ask of the system for it.
// The copy is plain and says only what is true: the listening is on this computer, nothing is saved or sent, and the
// question that follows is turned into text by the voice service chosen in Settings, Voice (Groq), which does get that audio.

export const WAKE_EXPLAIN: readonly string[] = [
  'While a Lumopolis map is open, Termpolis listens through your microphone for the words "Hey Lumo". That listening happens on this computer. The sound is never saved and never sent anywhere.',
  'A "Listening for Hey Lumo" light shows whenever the microphone is open. It closes when you close the map, minimise Termpolis or lock your computer.',
  'After you say "Hey Lumo", the question you ask next is turned into text by the voice service you chose in Settings, Voice, so that part of what you say is sent there. Without one set up, Termpolis can still hear "Hey Lumo" but cannot take your question by voice.',
  'Your computer will ask you to allow the microphone.',
]

export const WAKE_MIC_BLOCKED = "Termpolis couldn't use the microphone. Allow it in your computer's privacy settings, then try again."

/** Asks the system for the microphone once and lets it go at once. True when it was allowed. */
export async function askMicrophonePermission(): Promise<boolean> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((t) => t.stop())
    return true
  } catch {
    return false
  }
}
