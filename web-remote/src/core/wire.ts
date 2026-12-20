/** The one place the browser client reaches into the phone app's protocol code.
 *
 *  The wire format is not forked: these are the same modules the phone runs
 *  (mobile/src/wire and mobile/src/net), so a fix to the protocol lands in both
 *  clients. Everything here is plain TypeScript on @noble, with no React Native
 *  in it. `tests/web-remote/wireVectors.test.ts` pins the output of these
 *  modules to the golden vectors in docs/remote-wire-format.md section 12. */
export { fromHex, toHex, utf8Decode, utf8Encode, concat, equalBytes } from '../../../mobile/src/wire/bytes'
export { deviceIdFor, openPairingAck, sealPairingHello } from '../../../mobile/src/wire/pairing'
export {
  FRAME_KEEPALIVE,
  FRAME_PAIRING_ACK,
  FRAME_PAIRING_HELLO,
  FRAME_SESSION,
  FRAME_SESSION_HELLO,
  GREETING_HEADER_BYTES,
  SESSION_HEADER_BYTES,
  Handshake,
  deriveSessionRoomId,
  generateIdentity,
  pairingRoot,
  publicKeyFor,
} from '../../../mobile/src/wire/sessionCrypto'
export { deriveVerificationPhrase } from '../../../mobile/src/wire/safetyNumber'
export { MAX_DEVICE_LABEL, sanitizeDeviceLabel } from '../../../mobile/src/wire/deviceLabel'
export { parseQrPayload } from '../../../mobile/src/wire/qr'
export type { QrPayload } from '../../../mobile/src/wire/qr'
export {
  DEFAULT_RELAY_URL,
  NO_CAPABILITIES,
  RELAY_MAX_FRAME_BYTES,
  parseCapabilities,
  parseDirectoryListing,
  parseLaunchedAgent,
  parseRemoteMessage,
  parseTerminalList,
} from '../../../mobile/src/wire/protocol'
export type {
  AgentStatus,
  Capabilities,
  DirectoryListing,
  LaunchedAgent,
  OutputChunk,
  RelayControlFrame,
  RemoteAgent,
  RemoteRequest,
  TerminalSummary,
} from '../../../mobile/src/wire/protocol'
export { KEEPALIVE_MS, RelaySocket, backoffDelay } from '../../../mobile/src/net/relaySocket'
export type { RelaySocketDeps, RelayState, SocketLike } from '../../../mobile/src/net/relaySocket'
export { PAIRING_TIMEOUT_MS, pairWithDesktop } from '../../../mobile/src/net/pairingClient'
export type { PairingOutcome } from '../../../mobile/src/net/pairingClient'
export { MAX_REQUEST_BYTES, RemoteSession } from '../../../mobile/src/net/remoteSession'
export type { StatusUpdate } from '../../../mobile/src/net/remoteSession'
