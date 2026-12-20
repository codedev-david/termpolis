// The session half of the wire layer, re-exported so the client test needs one import.
export { FRAME_SESSION, Handshake } from '../../mobile/src/wire/sessionCrypto'
export type { SealedSession as SealedSessionLike } from '../../mobile/src/wire/sealedChannel'
