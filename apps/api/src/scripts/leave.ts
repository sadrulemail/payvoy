// Takes money out of a company account without Payvoy: no server and no database, only the chain, this script and the
// approvers' own wallets. See "Leaving without Payvoy" in docs/SECURITY.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  accountDomain,
  newSalt,
  ORDER_TYPES,
  SIGNER_ROLES,
  signerIdOf,
  walletKey,
  type Hex,
  type TypedDomain,
} from '@payvoy/core';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  isHex,
  parseUnits,
  recoverTypedDataAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { accountAbi, rulesAbi } from '../chain/artifacts.js';
import { explainRejection } from '../chain/errors.js';

const VALID_SECONDS = 14 * 86_400;
const USAGE = `Takes money out of a company account without Payvoy. It needs the chain and the approvers' wallets, nothing else.

  pnpm leave prepare --rpc <url> --account 0x… --to 0x… --token 0x… --amount 1250.00 [--out withdrawal.json]
  cast wallet sign --data --from-file withdrawal.json --ledger         (each approver, with their own wallet)
  pnpm leave send --rpc <url> --order withdrawal.json --signature 0x… --signature 0x…

"--amount all" takes everything. "send" uses the wallet whose key is in PRIVATE_KEY. It pays the network fee and needs no
right on the account. Without PRIVATE_KEY it prints the transaction, and any wallet can send it.`;

/** An EIP-712 message as wallets take it, in a file. */
export interface WithdrawalOrder {
  types: Record<string, readonly { name: string; type: string }[]>;
  primaryType: 'Withdrawal';
  domain: TypedDomain;
  message: { to: Hex; token: Hex; amount: string; validUntil: string; salt: string };
}

export async function prepareWithdrawal(input: {
  rpc: string;
  account: Hex;
  to: Hex;
  token: Hex;
  /** Such as "1250.00", or "all". */
  amount: string;
}): Promise<{ order: WithdrawalOrder; amount: string; approvals: number }> {
  const { account, to, token } = input;
  const client = createPublicClient({ transport: http(input.rpc) });
  const rules = { address: account, abi: rulesAbi } as const;
  const coin = { address: token, abi: erc20Abi } as const;
  const [chainId, block, policy, known, counts, frozen, decimals, symbol, balance] = await Promise.all([
    client.getChainId(),
    client.getBlock(),
    client.readContract({ ...rules, functionName: 'getPolicy' }),
    client.readContract({ ...rules, functionName: 'isKnownPayee', args: [to] }),
    client.readContract({ ...rules, functionName: 'signerCounts' }),
    client.readContract({ ...rules, functionName: 'isFrozen' }),
    client.readContract({ ...coin, functionName: 'decimals' }),
    client.readContract({ ...coin, functionName: 'symbol' }),
    client.readContract({ ...coin, functionName: 'balanceOf', args: [account] }),
  ]);
  if (frozen) throw new Error('The account is frozen. Its administrators have to lift that first.');
  const amount = input.amount === 'all' ? balance : parseUnits(input.amount, decimals);
  if (amount <= 0n) throw new Error('There is nothing to take out.');
  if (amount > balance) throw new Error(`The account holds ${formatUnits(balance, decimals)} ${symbol}.`);
  const now = Math.max(Math.floor(Date.now() / 1000), Number(block.timestamp));
  // As the contract counts it: the highest tier, and more for an address it does not know, up to everybody.
  const tier = policy.tiers.at(-1)!.approvals;
  const approvals = known ? tier : Math.min(tier + policy.newPayeeApprovals, Number(counts[1]));
  return {
    order: {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Withdrawal: ORDER_TYPES.Withdrawal!,
      },
      primaryType: 'Withdrawal',
      domain: accountDomain(chainId, account),
      message: {
        to,
        token,
        amount: amount.toString(),
        validUntil: String(now + VALID_SECONDS),
        salt: newSalt(),
      },
    },
    amount: `${formatUnits(amount, decimals)} ${symbol}`,
    approvals,
  };
}

/** Puts the signatures under the order. With a key it is sent; without one the finished transaction comes back. */
export async function sendWithdrawal(input: {
  rpc: string;
  order: WithdrawalOrder;
  signatures: Hex[];
  privateKey?: Hex;
}): Promise<{ hash: Hex } | { to: Hex; data: Hex }> {
  const { domain, types } = input.order;
  const account = domain.verifyingContract;
  const client = createPublicClient({ transport: http(input.rpc) });
  if ((await client.getChainId()) !== domain.chainId) {
    throw new Error(
      `This order is for chain ${domain.chainId}, and the address of the node leads to another one.`,
    );
  }
  const { to, token, ...numbers } = input.order.message;
  const message = {
    to,
    token,
    amount: BigInt(numbers.amount),
    validUntil: BigInt(numbers.validUntil),
    salt: BigInt(numbers.salt),
  };
  const approvals = await Promise.all(
    input.signatures.map(async (signature) => {
      const signer = await recoverTypedDataAddress({
        domain,
        types: { Withdrawal: types.Withdrawal! },
        primaryType: 'Withdrawal',
        message,
        signature,
      });
      const signerId = signerIdOf(walletKey(signer));
      const key = await client.readContract({
        address: account,
        abi: rulesAbi,
        functionName: 'getSigner',
        args: [signerId],
      });
      if (!(key.roles & SIGNER_ROLES.approver)) {
        throw new Error(
          `A signature is from ${signer}, who may not approve here, or it is for another order.`,
        );
      }
      return { signerId, signature };
    }),
  );
  // The contract wants them in order, so that nobody counts twice.
  approvals.sort((a, b) => (a.signerId < b.signerId ? -1 : 1));
  const call = { abi: accountAbi, functionName: 'withdraw', args: [message, approvals] } as const;
  const sender = input.privateKey ? privateKeyToAccount(input.privateKey) : undefined;
  try {
    await client.simulateContract({ ...call, address: account, account: sender });
  } catch (error) {
    const reverted =
      error instanceof BaseError
        ? error.walk((cause) => cause instanceof ContractFunctionRevertedError)
        : null;
    if (!(reverted instanceof ContractFunctionRevertedError) || !reverted.data) throw error;
    throw new Error(explainRejection(reverted.data.errorName, reverted.data.args ?? []), { cause: error });
  }
  if (!sender) return { to: account, data: encodeFunctionData(call) };
  const wallet = createWalletClient({ account: sender, transport: http(input.rpc) });
  const hash = await wallet.writeContract({ ...call, address: account, chain: null });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`The transaction ${hash} failed.`);
  return { hash };
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      rpc: { type: 'string' },
      account: { type: 'string' },
      to: { type: 'string' },
      token: { type: 'string' },
      amount: { type: 'string' },
      out: { type: 'string', default: 'withdrawal.json' },
      order: { type: 'string', default: 'withdrawal.json' },
      signature: { type: 'string', multiple: true },
    },
  });
  // pnpm changes the folder; the files belong to where the command was typed.
  const file = (path: string) => resolve(process.env.INIT_CWD ?? '.', path);
  const address = (name: 'account' | 'to' | 'token'): Hex => {
    const value = values[name];
    if (!value || !isAddress(value)) throw new Error(`--${name} needs an address.\n\n${USAGE}`);
    return value.toLowerCase() as Hex;
  };
  const [command] = positionals;
  if (!values.rpc || !['prepare', 'send'].includes(command ?? '')) throw new Error(USAGE);

  if (command === 'prepare') {
    if (!values.amount) throw new Error(`--amount is missing.\n\n${USAGE}`);
    const path = file(values.out);
    if (existsSync(path)) throw new Error(`${path} exists already. Name another file with --out.`);
    const to = address('to');
    const { order, amount, approvals } = await prepareWithdrawal({
      rpc: values.rpc,
      account: address('account'),
      to,
      token: address('token'),
      amount: values.amount,
    });
    writeFileSync(path, `${JSON.stringify(order, null, 2)}\n`, { flag: 'wx' });
    console.log(
      `${amount} to ${to}, valid for ${VALID_SECONDS / 86_400} days, is in ${path}.\n` +
        `It takes ${approvals} signature${approvals === 1 ? '' : 's'} by approvers of this account.`,
    );
    return;
  }
  const signatures = (values.signature ?? []).filter((value): value is Hex => isHex(value));
  if (!signatures.length || signatures.length !== values.signature?.length) {
    throw new Error(`--signature needs what a wallet returned, starting with 0x.\n\n${USAGE}`);
  }
  const key = process.env.PRIVATE_KEY || undefined;
  if (key !== undefined && !isHex(key)) throw new Error('PRIVATE_KEY has to start with 0x.');
  const sent = await sendWithdrawal({
    rpc: values.rpc,
    order: JSON.parse(readFileSync(file(values.order), 'utf8')) as WithdrawalOrder,
    signatures,
    ...(key ? { privateKey: key } : {}),
  });
  console.log(
    'hash' in sent
      ? `Done in transaction ${sent.hash}.`
      : `Checked: this goes through. Send it with any wallet.\n\nTo:   ${sent.to}\nData: ${sent.data}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
