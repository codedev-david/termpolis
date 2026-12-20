// @vitest-environment node
//
// The wire format, section 12 of docs/remote-wire-format.md: the same golden
// vectors the phone app's tests check, run here through the module the web page
// imports (web-remote/src/core/wire.ts), so a drift between the browser build
// and the desktop would fail CI rather than a pairing.
import { describe, expect, it } from 'vitest'
import {
  deriveSessionRoomId,
  deriveVerificationPhrase,
  deviceIdFor,
  FRAME_SESSION,
  fromHex,
  Handshake,
  openPairingAck,
  pairingRoot,
  parseQrPayload,
  publicKeyFor,
  sealPairingHello,
  toHex,
  utf8Encode,
} from '../../web-remote/src/core/wire'

const DESKTOP_ID_SK = '11'.repeat(32)
const DEVICE_ID_SK = '22'.repeat(32)
const DESKTOP_EPH_SK = '33'.repeat(32)
const DEVICE_EPH_SK = '44'.repeat(32)
const PAIRING_ID = '0123456789abcdef0123456789abcdef'
const ONE_TIME_SECRET = 'aa'.repeat(32)
const DESKTOP_ID_PK = '7b4e909bbe7ffe44c465a220037d608ee35897d31ef972f07f74892cb0f73f13'
const DEVICE_ID_PK = '0faa684ed28867b97f4a6a2dee5df8ce974e76b7018e3f22a1c4cf2678570f20'
const DEVICE_ID = '12faa049f0ec7720'
const SESSION_ROOM_ID = 'c9dc49b87f0dc983be61f034ceab7c52'
const PAIRING_ROOT = '4bc2d5c4a6e0afc1271ef4bc1d5abbadcdbd6c8ab1d20580a76fcf84c7413762'
const PHRASE = 'hurdle desert ember kelp velvet tundra thicket pebble'

const DESKTOP_HELLO =
  '037b0d47d93427f8311160781c7c733fd89f88970aef490d8aa0ee19a4cb8a1b140000000000004e' +
  '3e2c52e1bf5db5275ed739c1ccf1213e2f439b8c85808d50840539048ec50df4560e0deed81054'
const DEVICE_HELLO =
  '03ff2ee45601ec1b67310c7790404585ae697331eee1c1f8cf2419731c1fff3e6b000000000000ff' +
  '9d3f9caf2252eda92794b52a8c84ca560016a24ef17718cc2a72c02262d859e881a5d8aac2a7'
const D2P_0 =
  '04000000000000bffaf517d1df8789618e3ca2997945eb3c91937be39b360bc1d86dde6043cc98d7' +
  '9abd82e8c05592fb9c34e8ef0eda17'
const D2P_1 =
  '040000000000019998de6962497e05e699698a3766a6ad231ccaeb5675e77ca4d60e9d98df86e2e4' +
  '9323a050c5f1de4d2bb87724832b94'
const P2D_0 =
  '040000000000008ef9a596d3ee7d5353b7dc6bd3da2d8b8fe43237783a9dd938d9f78c66625218cd' +
  '005aed0b0eb419434def65dc31ab9cf5236ed96dd3df0856d36c'
const HELLO_ASCII =
  '010faa684ed28867b97f4a6a2dee5df8ce974e76b7018e3f22a1c4cf2678570f2000000000000020' +
  '81553da47997d20ba9ead687b5284bc29952a3fa91efcff877f847813c9b10cddd32a7d112f4ee6' +
  '45add4095efbc5f45797dcacdd271e925ecab97466b3a7ecb3fba9bd3cd247ce0f2ea6ee5313cf1' +
  '323e3e5fd8f54fafcad27a09d5b774cb629d9953544b558a9e8c8f35157d4a630821b9da811a465' +
  'aa39c3d02029d4a58'
const ACK =
  '02000000000000d58c0735797b5b7a4a055b26fff0cb3cc88c3a055e9452feee281c91e91cd4859f' +
  '6c24be770d00f17470eb1a8f69659a9cccb79167'

describe('wire format section 12, through the web build', () => {
  it('derives the golden public keys, device id, room id and pairing root', () => {
    expect(publicKeyFor(DESKTOP_ID_SK)).toBe(DESKTOP_ID_PK)
    expect(publicKeyFor(DEVICE_ID_SK)).toBe(DEVICE_ID_PK)
    expect(deviceIdFor(DEVICE_ID_PK)).toBe(DEVICE_ID)
    expect(deriveSessionRoomId(DEVICE_ID_SK, DESKTOP_ID_PK)).toBe(SESSION_ROOM_ID)
    expect(deriveSessionRoomId(DESKTOP_ID_SK, DEVICE_ID_PK)).toBe(SESSION_ROOM_ID)
    expect(toHex(pairingRoot(DEVICE_ID_SK, DESKTOP_ID_PK, PAIRING_ID))).toBe(PAIRING_ROOT)
  })

  it('shows both sides the same eight safety words', () => {
    expect(deriveVerificationPhrase(DESKTOP_ID_PK, DEVICE_ID_PK)).toBe(PHRASE)
    expect(deriveVerificationPhrase(DEVICE_ID_PK, DESKTOP_ID_PK)).toBe(PHRASE)
  })

  it('seals the golden pairing hello and opens the golden ack', () => {
    const hello = sealPairingHello({
      deviceSecretKey: DEVICE_ID_SK,
      devicePublicKey: DEVICE_ID_PK,
      desktopPublicKey: DESKTOP_ID_PK,
      pairingId: PAIRING_ID,
      label: 'Pixel 9 Pro',
      oneTimeSecret: ONE_TIME_SECRET,
    })
    expect(toHex(hello)).toBe(HELLO_ASCII)
    expect(
      openPairingAck({
        frame: fromHex(ACK),
        deviceSecretKey: DEVICE_ID_SK,
        desktopPublicKey: DESKTOP_ID_PK,
        pairingId: PAIRING_ID,
      }),
    ).toEqual({ deviceId: DEVICE_ID, desktopName: null })
  })

  it('produces the golden greetings and session frames, and each side opens the other\'s', () => {
    const desktop = new Handshake('desktop', DESKTOP_ID_SK, DEVICE_ID_PK, DESKTOP_EPH_SK)
    const device = new Handshake('device', DEVICE_ID_SK, DESKTOP_ID_PK, DEVICE_EPH_SK)
    const desktopGreeting = desktop.greeting()
    const deviceGreeting = device.greeting()
    expect(toHex(desktopGreeting)).toBe(DESKTOP_HELLO)
    expect(toHex(deviceGreeting)).toBe(DEVICE_HELLO)

    const desktopSession = desktop.accept(deviceGreeting)
    const deviceSession = device.accept(desktopGreeting)
    if (desktopSession === null || deviceSession === null) throw new Error('a greeting was refused')
    const header = Uint8Array.from([FRAME_SESSION])

    const d0 = desktopSession.seal(header, utf8Encode('{"kind":"ok","id":1,"data":null}'))
    const d1 = desktopSession.seal(header, utf8Encode('{"kind":"ok","id":2,"data":null}'))
    expect(toHex(d0)).toBe(D2P_0)
    expect(toHex(d1)).toBe(D2P_1)
    const request = utf8Encode('{"id":1,"request":{"kind":"listTerminals"}}')
    const p0 = deviceSession.seal(header, request)
    expect(toHex(p0)).toBe(P2D_0)

    expect(deviceSession.open(d0, 1)).toEqual(utf8Encode('{"kind":"ok","id":1,"data":null}'))
    expect(desktopSession.open(p0, 1)).toEqual(request)
  })

  it('refuses a frame that was altered', () => {
    const desktop = new Handshake('desktop', DESKTOP_ID_SK, DEVICE_ID_PK, DESKTOP_EPH_SK)
    const device = new Handshake('device', DEVICE_ID_SK, DESKTOP_ID_PK, DEVICE_EPH_SK)
    const deviceSession = device.accept(desktop.greeting())
    const desktopSession = desktop.accept(device.greeting())
    if (deviceSession === null || desktopSession === null) throw new Error('a greeting was refused')
    const frame = desktopSession.seal(Uint8Array.from([FRAME_SESSION]), utf8Encode('hi'))
    const altered = frame.slice()
    altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 1
    expect(deviceSession.open(altered, 1)).toBeNull()
  })
})

describe('the pairing offer the desktop puts in a browser code', () => {
  it('is the same five-field offer the phone QR carries', () => {
    const offer = {
      v: 1,
      relayUrl: 'wss://relay.termpolis.com',
      pairingId: PAIRING_ID,
      desktopPublicKey: DESKTOP_ID_PK,
      oneTimeSecret: ONE_TIME_SECRET,
    }
    expect(parseQrPayload(JSON.stringify(offer))).toEqual(offer)
    expect(parseQrPayload(JSON.stringify({ ...offer, v: 2 }))).toBeNull()
  })
})
