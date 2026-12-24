import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { passkeyChallenge, type Hex } from '@payvoy/core';

const base64Url = (bytes: Buffer) => bytes.toString('base64url');

/** A passkey in software. It answers the way a phone or a security key does when the browser asks it. */
export function softPasskey(host = 'localhost', origin = 'http://localhost:5873') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialId = base64Url(randomBytes(16));
  const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    credentialId,
    register: (options: { token: string; challenge: string }) => ({
      method: 'passkey' as const,
      token: options.token,
      credentialId,
      clientDataJSON: base64Url(clientData('webauthn.create', options.challenge)),
      publicKey: base64Url(publicKey.export({ format: 'der', type: 'spki' })),
      label: 'Test phone',
    }),
    /** `flags` 5: somebody was there, and unlocked the device. */
    approve(hash: Hex, flags = 5) {
      const client = clientData('webauthn.get', passkeyChallenge(hash));
      const authenticatorData = Buffer.concat([
        createHash('sha256').update(host).digest(),
        Buffer.from([flags, 0, 0, 0, 7]),
      ]);
      const signed = Buffer.concat([authenticatorData, createHash('sha256').update(client).digest()]);
      return {
        method: 'passkey' as const,
        credentialId,
        authenticatorData: base64Url(authenticatorData),
        clientDataJSON: base64Url(client),
        signature: base64Url(sign('sha256', signed, privateKey)),
      };
    },
  };
}
