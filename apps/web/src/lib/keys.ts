import type { Order, PasskeyOptions } from '@payvoy/api/contract';
import {
  accountDomain,
  fromBase64Url,
  fromHex,
  ORDER_KINDS,
  ORDER_TYPES,
  orderHash,
  toBase64Url,
  type Hex,
} from '@payvoy/core';
import { api } from './api';

/** What stays on this device: approval keys as passkeys, or in a browser wallet. The server never sees either. */

const bytes = (buffer: ArrayBuffer): string => toBase64Url(new Uint8Array(buffer));

export const passkeysWork = (): boolean =>
  typeof window.PublicKeyCredential === 'function' && window.isSecureContext;

/** Browsers say why with a name, not with words meant for people. */
function explain(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError')
    return new Error('Nothing was signed: the request was closed or timed out.');
  if (name === 'InvalidStateError') return new Error('This device already holds a passkey for you.');
  if (name === 'NotSupportedError')
    return new Error('This device cannot make the kind of passkey that signs payments.');
  if (name === 'SecurityError')
    return new Error('Passkeys need a secure address (https, or localhost), and this is not one.');
  return error instanceof Error ? error : new Error('The device did not answer.');
}

/** Makes a passkey on this device and returns what the server needs to register it. */
export async function createPasskey(label: string) {
  const options = await api<PasskeyOptions>('/v1/account/passkey-options');
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        rp: options.rp,
        user: { ...options.user, id: fromBase64Url(options.user.id) as BufferSource },
        challenge: fromBase64Url(options.challenge) as BufferSource,
        // Only this curve: it is the one the chain can check.
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
        timeout: 120_000,
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    throw explain(error);
  }
  const response = credential?.response as AuthenticatorAttestationResponse | undefined;
  const publicKey = response?.getPublicKey();
  if (!credential || !response || !publicKey) throw new Error('The device did not make a passkey.');
  return {
    method: 'passkey' as const,
    token: options.token,
    credentialId: bytes(credential.rawId),
    clientDataJSON: bytes(response.clientDataJSON),
    publicKey: bytes(publicKey),
    label,
  };
}

/** The fingerprint of an order, worked out here from the words on the screen, not taken from the server. */
export function localHash(order: Pick<Order, 'kind' | 'message' | 'signing'>): Hex | null {
  if (!order.signing.account) return null;
  return orderHash(order.signing.chainId, order.signing.account, order.kind, order.message as never);
}

/** The hash to sign, but only if the server's says the same. */
function hashToSign(order: Order): Hex {
  const hash = localHash(order);
  if (hash !== order.hash)
    throw new Error('What the server wants signed is not what this page shows. Nothing was signed.');
  return hash;
}

async function withPasskey(order: Order) {
  const { key } = order.you;
  if (!key?.credentialId) throw new Error('No passkey is registered for you.');
  const challenge = fromHex(hashToSign(order));
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        challenge: challenge as BufferSource,
        allowCredentials: [{ type: 'public-key', id: fromBase64Url(key.credentialId) as BufferSource }],
        userVerification: 'required',
        timeout: 120_000,
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    throw explain(error);
  }
  if (!credential) throw new Error('The device did not sign.');
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    method: 'passkey' as const,
    credentialId: bytes(credential.rawId),
    authenticatorData: bytes(response.authenticatorData),
    clientDataJSON: bytes(response.clientDataJSON),
    signature: bytes(response.signature),
  };
}

// ------------------------------------------------------------------ browser wallets

interface WalletProvider {
  request(input: { method: string; params?: unknown[] }): Promise<unknown>;
}
export const wallet = (): WalletProvider | null =>
  (window as unknown as { ethereum?: WalletProvider }).ethereum ?? null;

function requireWallet(): WalletProvider {
  const found = wallet();
  if (!found) throw new Error('No browser wallet was found. Install one, or use a passkey.');
  return found;
}

async function ask<T>(method: string, params?: unknown[]): Promise<T> {
  try {
    return (await requireWallet().request({ method, ...(params ? { params } : {}) })) as T;
  } catch (error) {
    if ((error as { code?: number }).code === 4001)
      throw new Error('The wallet declined. Nothing was signed.', { cause: error });
    throw new Error((error as { message?: string }).message ?? 'The wallet did not answer.', {
      cause: error,
    });
  }
}

export async function walletAccount(): Promise<Hex> {
  const [account] = await ask<Hex[]>('eth_requestAccounts');
  if (!account) throw new Error('The wallet did not share an account.');
  return account;
}

/** Registers a wallet: it signs one sentence, which costs nothing and moves nothing. */
export async function connectWallet(label: string) {
  const address = await walletAccount();
  const { statement } = await api<{ statement: string }>('/v1/account/wallet-statement');
  const message = `0x${[...new TextEncoder().encode(statement)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  const signature = await ask<string>('personal_sign', [message, address]);
  return { method: 'wallet' as const, address, signature, label };
}

/** EIP-712 typed data, so the wallet can show the fields of the order in its own window. */
export async function signTyped(
  address: Hex,
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex },
  types: Readonly<Record<string, readonly { name: string; type: string }[]>>,
  primaryType: string,
  message: object,
): Promise<string> {
  const typed = {
    domain,
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      ...types,
    },
    primaryType,
    message,
  };
  return ask<string>('eth_signTypedData_v4', [address, JSON.stringify(typed)]);
}

/** Switches the wallet to the chain, and adds it first if the wallet does not know it. */
export async function switchChain(chainId: number): Promise<void> {
  const id = `0x${chainId.toString(16)}`;
  if ((await ask<string>('eth_chainId')) === id) return;
  await ask('wallet_switchEthereumChain', [{ chainId: id }]);
}

async function withWallet(order: Order) {
  const { key } = order.you;
  if (!key?.address || !order.signing.account) throw new Error('No wallet is registered for you.');
  hashToSign(order);
  const { type } = ORDER_KINDS[order.kind];
  // Only the types this order uses: some wallets refuse data with others in it.
  const needed = [type, ...ORDER_TYPES[type]!.map((field) => field.type.replace('[]', ''))];
  const types = Object.fromEntries(Object.entries(ORDER_TYPES).filter(([name]) => needed.includes(name)));
  const signature = await signTyped(
    key.address as Hex,
    accountDomain(order.signing.chainId, order.signing.account) as Parameters<typeof signTyped>[1],
    types,
    type,
    order.message,
  );
  return { method: 'wallet' as const, signature };
}

/** Approves an order with whatever key this person has. Passkeys and wallets sign here, on this device. */
export async function approve(order: Order): Promise<Order> {
  const kind = order.you.key?.kind;
  const proof =
    kind === 'passkey'
      ? await withPasskey(order)
      : kind === 'wallet'
        ? await withWallet(order)
        : { method: 'hosted' as const };
  return api<Order>(`/v1/orders/${order.id}/approve`, { body: proof });
}

/**
 * Signs at once where this person may, for steps that should not wait for a second look. If signing fails or is called
 * off, the order stays open and its page takes over.
 */
export const signNow = async (order: Order): Promise<Order> =>
  order.you.canApprove ? approve(order).catch(() => order) : order;
