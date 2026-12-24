import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { fromHex, toBase64Url, toHex, type Hex } from './encoding.js';
import { words } from './typed-data.js';

/**
 * Passkey signatures, in the shape `SignatureVerifier.sol` reads them. The device signs
 * `sha256(authenticatorData ‖ sha256(clientDataJSON))`, and the client data carries the order hash as its challenge.
 */
export interface PasskeyAssertion {
  authenticatorData: Uint8Array;
  clientDataJSON: string;
  /** ASN.1 DER, as browsers return it. */
  signature: Uint8Array;
}

const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const toBigInt = (bytes: Uint8Array) => bytes.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
const toBytes32 = (value: bigint) => fromHex(value.toString(16).padStart(64, '0'));

/** The two numbers of a signature, with the second one in the lower half as the contract requires. */
export function readDerSignature(der: Uint8Array): { r: Hex; s: Hex } {
  let at = 0;
  const next = () => {
    const byte = der[at++];
    if (byte === undefined) throw new TypeError('The passkey signature is cut short');
    return byte;
  };
  const integer = () => {
    if (next() !== 0x02) throw new TypeError('Not a passkey signature');
    const length = next();
    const bytes = der.subarray(at, at + length);
    if (length === 0 || length > 33 || bytes.length !== length)
      throw new TypeError('Not a passkey signature');
    at += length;
    return toBigInt(bytes);
  };
  if (next() !== 0x30 || next() !== der.length - 2) throw new TypeError('Not a passkey signature');
  const r = integer();
  let s = integer();
  if (at !== der.length) throw new TypeError('Not a passkey signature');
  if (s > ORDER / 2n) s = ORDER - s;
  return { r: toHex(toBytes32(r)), s: toHex(toBytes32(s)) };
}

export const passkeyChallenge = (digest: Hex): string => toBase64Url(fromHex(digest));

function padded(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.length / 32) * 32);
  out.set(bytes);
  return out;
}

/** `abi.encode(r, s, challengeIndex, typeIndex, authenticatorData, clientDataJSON)`. */
export function encodePasskeySignature(assertion: PasskeyAssertion): Hex {
  const { r, s } = readDerSignature(assertion.signature);
  const json = utf8ToBytes(assertion.clientDataJSON);
  // Positions in bytes. The keys come first in what browsers write, before any non-ASCII text could shift them.
  const challengeAt = assertion.clientDataJSON.indexOf('"challenge":"');
  const typeAt = assertion.clientDataJSON.indexOf('"type":"webauthn.get"');
  if (challengeAt < 0 || typeAt < 0) throw new TypeError('The device did not sign a payment approval');
  const auth = padded(assertion.authenticatorData);
  return toHex(
    concatBytes(
      words(r, s, challengeAt, typeAt, 6 * 32, 6 * 32 + 32 + auth.length),
      words(assertion.authenticatorData.length),
      auth,
      words(json.length),
      padded(json),
    ),
  );
}

export interface PasskeyCheck {
  x: Hex;
  y: Hex;
  digest: Hex;
  /** The web address the passkey belongs to: its hash is part of what the device signs. */
  rpId: string;
}

/** Checks an approval before it is stored, so a bad one is refused at once and not only by the contract. */
export function verifyPasskey(assertion: PasskeyAssertion, expected: PasskeyCheck): boolean {
  try {
    const client = JSON.parse(assertion.clientDataJSON) as { type?: string; challenge?: string };
    if (client.type !== 'webauthn.get' || client.challenge !== passkeyChallenge(expected.digest))
      return false;
    const data = assertion.authenticatorData;
    if (data.length < 37 || toHex(data.subarray(0, 32)) !== toHex(sha256(utf8ToBytes(expected.rpId))))
      return false;
    // User present (1) and user verified (4): someone unlocked the device with a face, finger or PIN.
    if ((data[32]! & 5) !== 5) return false;
    const { r, s } = readDerSignature(assertion.signature);
    const message = concatBytes(data, sha256(utf8ToBytes(assertion.clientDataJSON)));
    const key = concatBytes(Uint8Array.of(4), fromHex(expected.x), fromHex(expected.y));
    return p256.verify(concatBytes(fromHex(r), fromHex(s)), message, key, { prehash: true });
  } catch {
    return false;
  }
}

/** The point of a P-256 key from the SubjectPublicKeyInfo a browser returns when a passkey is made. */
export function readPublicKey(spki: Uint8Array): { x: Hex; y: Hex } {
  const point = spki.subarray(spki.length - 65);
  if (spki.length !== 91 || point[0] !== 4) throw new TypeError('This passkey does not use the P-256 curve');
  p256.Point.fromBytes(point).assertValidity();
  return { x: toHex(point.subarray(1, 33)), y: toHex(point.subarray(33, 65)) };
}
