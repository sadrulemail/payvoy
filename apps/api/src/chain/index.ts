import {
  CURRENCIES,
  CURRENCY_CODES,
  isCurrency,
  toMicro,
  toPrice,
  TRANSFER_TYPES,
  type Currency,
  type Hex,
} from '@payvoy/core';
import {
  BlockNotFoundError,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  defineChain,
  http,
  keccak256,
  parseEventLogs,
  serializeSignature,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Log,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, sign } from 'viem/accounts';
import type { Config, ContractAddresses } from '../config.js';
import { LOCAL_CHAIN_ID } from '../config.js';
import type { SettingsStore } from '../lib/settings.js';
import { whenReady } from '../lib/wait.js';
import * as artifacts from './artifacts.js';
import { type AppError } from '../lib/errors.js';
import { ChainRejection, explainRejection } from './errors.js';

export { ChainRejection } from './errors.js';

export type ContractName = keyof ContractAddresses;
/** A named contract, a company account, a coin or its price feed. */
export type Target = ContractName | { account: Hex } | { coin: Currency } | { feed: Currency };

export interface CoinInfo {
  currency: Currency;
  symbol: string;
  name: string;
  address: Hex;
  feed: Hex;
  /** EIP-712 version, needed to sign transfer authorisations. */
  version: string;
}

export interface ChainInfo {
  network: string;
  chainId: number;
  operator: Hex;
  explorerUrl: string | null;
  contracts: ContractAddresses;
  coins: CoinInfo[];
  /** True when Payvoy deployed the coins and feeds itself: play money and simulated rates. */
  demoCoins: boolean;
  startBlock: number;
}

export interface ChainEvent {
  name: string;
  args: Record<string, unknown>;
  address: Hex;
  txHash: Hex;
  blockNumber: number;
  logIndex: number;
}

export interface ChainReceipt {
  txHash: Hex;
  blockNumber: number;
  events: ChainEvent[];
}

/** A provider's exchange quote, as `FxDesk.Quote`. Amounts are millionths. */
export interface QuoteMessage {
  maker: Hex;
  taker: Hex;
  sellToken: Hex;
  buyToken: Hex;
  sellAmount: number;
  buyAmount: number;
  validUntil: number;
  quoteId: string;
}
export const NO_QUOTE: QuoteMessage = {
  maker: zeroAddress,
  taker: zeroAddress,
  sellToken: zeroAddress,
  buyToken: zeroAddress,
  sellAmount: 0,
  buyAmount: 0,
  validUntil: 0,
  quoteId: '0',
};

const QUOTE_TYPES = {
  Quote: [
    { name: 'maker', type: 'address' },
    { name: 'taker', type: 'address' },
    { name: 'sellToken', type: 'address' },
    { name: 'buyToken', type: 'address' },
    { name: 'sellAmount', type: 'uint256' },
    { name: 'buyAmount', type: 'uint256' },
    { name: 'validUntil', type: 'uint64' },
    { name: 'quoteId', type: 'uint256' },
  ],
} as const;

export interface ChainGateway {
  readonly info: ChainInfo;
  coin(currency: Currency): CoinInfo;
  /** The currency of a coin's address, or null for a coin the platform does not know. */
  currencyOf(token: string): Currency | null;
  newWallet(): { address: Hex; privateKey: Hex };
  addressOf(privateKey: Hex): Hex;
  /** Signs an order hash with a wallet key: 65 bytes, r ‖ s ‖ v. */
  signDigest(privateKey: Hex, digest: Hex): Promise<Hex>;
  signQuote(privateKey: Hex, quote: QuoteMessage): Promise<Hex>;
  /** Signs an ERC-3009 transfer, the way an x402 client does. */
  signTransfer(
    privateKey: Hex,
    currency: Currency,
    transfer: { to: Hex; value: number; validAfter: number; validBefore: number; nonce: Hex },
  ): Promise<Hex>;
  read<T>(target: Target, functionName: string, args?: readonly unknown[]): Promise<T>;
  /** Sends a transaction and waits for it. `as` sends from someone's own wallet instead of the relayer's. */
  send(target: Target, functionName: string, args: readonly unknown[], as?: Hex): Promise<ChainReceipt>;
  /** Everything that happened in a range of blocks, in order: transfers of `holders` and all events of `accounts`. */
  events(from: number, to: number, filter: { accounts: Hex[]; holders: Hex[] }): Promise<ChainEvent[]>;
  /** The first event with these indexed values, or null. */
  find(
    target: ContractName,
    eventName: string,
    args: Record<string, unknown>,
  ): Promise<{ txHash: Hex; blockNumber: number } | null>;
  /** What a failure inside a pay run means, from the raw bytes the contract kept. */
  explain(reason: Hex): string;
  blockNumber(): Promise<number>;
  /** Null if the node does not have this block. */
  blockHash(blockNumber: number): Promise<Hex | null>;
  blockTime(blockNumber: number): Promise<number>;
  /** Timestamp the next block would carry, in seconds: what the contracts compare against. */
  now(): Promise<number>;
  balance(currency: Currency, holder: Hex): Promise<number>;
  /** Demo coins only. */
  mint(currency: Currency, to: Hex, amount: number): Promise<ChainReceipt>;
  /** Local chain only: moves its clock forward. Used to tell the demo's story over several months. */
  travelTo(seconds: number): Promise<void>;
  /** Brings a local chain that is behind to the present: a new one starts in the past, for the demo's sake. */
  catchUp(): Promise<void>;
  /** Why nothing is sent any more: the books and the chain do not agree. Null as long as all is well. */
  readonly halted: AppError | null;
  halt(reason: AppError | null): void;
}

const ABIS = {
  coin: artifacts.coinAbi,
  feed: artifacts.feedAbi,
  screening: artifacts.screeningAbi,
  fx: artifacts.fxAbi,
  settlement: artifacts.settlementAbi,
  escrow: artifacts.escrowAbi,
  verifier: artifacts.verifierAbi,
  rules: artifacts.rulesAbi,
  account: artifacts.accountAbi,
  factory: artifacts.factoryAbi,
  anchor: artifacts.anchorAbi,
} as const satisfies Record<string, readonly unknown[]>;
type ArtifactName = keyof typeof ABIS;
const BYTECODE: Record<ArtifactName, Hex> = {
  coin: artifacts.coinBytecode,
  feed: artifacts.feedBytecode,
  screening: artifacts.screeningBytecode,
  fx: artifacts.fxBytecode,
  settlement: artifacts.settlementBytecode,
  escrow: artifacts.escrowBytecode,
  verifier: artifacts.verifierBytecode,
  rules: artifacts.rulesBytecode,
  account: artifacts.accountBytecode,
  factory: artifacts.factoryBytecode,
  anchor: artifacts.anchorBytecode,
};

/** Events and errors of every contract: one transaction touches several, and errors travel up through all of them. */
const pick = (type: 'event' | 'error') => {
  const seen = new Set<string>();
  return Object.values(ABIS)
    .flat()
    .filter((entry) => {
      if (entry.type !== type) return false;
      const signature = `${entry.name}(${entry.inputs.map((input) => `${input.type}${'indexed' in input && input.indexed}`)})`;
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    }) as unknown as Abi;
};
const ALL_EVENTS = pick('event');
const ALL_ERRORS = pick('error');
const CALL_ABIS = Object.fromEntries(
  Object.entries(ABIS).map(([name, abi]) => [
    name,
    [...(abi as readonly { type: string }[]).filter((entry) => entry.type === 'function'), ...ALL_ERRORS],
  ]),
) as unknown as Record<ArtifactName, Abi>;
const TRANSFER_EVENT = ALL_EVENTS.find((entry) => 'name' in entry && entry.name === 'Transfer');

export const roleId = (name: string): Hex => keccak256(toHex(name));

/** Gas a wallet needs for a few transactions of its own, with room to spare. */
const WALLET_GAS = 3_000_000n;
/** Price feeds for currencies are updated at least once a day; some room for a late one. */
const FEED_MAX_AGE = 26 * 3600;
/** Addresses per log query; providers limit how many a filter may name. */
const FILTER_SIZE = 500;

const lower = (value: string) => value.toLowerCase() as Hex;

/**
 * Talks to the contracts on any EVM chain: Anvil locally, a public payment chain or L2 otherwise. With
 * CHAIN_AUTO_DEPLOY everything is deployed on first start and remembered.
 */
export async function createChainGateway(
  config: Config,
  settings: SettingsStore,
  log: { info: (message: string) => void },
): Promise<ChainGateway> {
  const { chainId, chainName, rpcUrl, privateKey } = config.chain;
  const isLocal = chainId === LOCAL_CHAIN_ID;
  const chain = defineChain({
    id: chainId,
    name: chainName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const transport = http(rpcUrl);
  // Reads that are asked for together travel together: 500 payees are one question to a distant node, not 500.
  const reading = http(rpcUrl, { batch: { batchSize: 100 } });
  // A local node mines at once; a shared network should not be asked many times a second.
  const pollingInterval = isLocal ? 25 : 1000;
  const publicClient = createPublicClient({ chain, transport: reading, pollingInterval });
  const operator = privateKeyToAccount(privateKey);
  const walletFor = (key: Hex) => createWalletClient({ chain, transport, account: privateKeyToAccount(key) });
  const operatorWallet = walletFor(privateKey);

  const actualChainId = await whenReady('the blockchain', () => publicClient.getChainId(), { log: log.info });
  if (actualChainId !== chainId) {
    throw new Error(`CHAIN_ID is ${chainId} but the RPC endpoint serves chain ${actualChainId}`);
  }
  /** A local node has mined the transaction by the time it answers, so there is nothing to wait for. */
  const receiptOf = async (hash: Hex) => {
    const mined = isLocal ? await publicClient.getTransactionReceipt({ hash }).catch(() => null) : null;
    return mined ?? publicClient.waitForTransactionReceipt({ hash });
  };
  const hasCode = async (address: Address) => {
    const code = await publicClient.getCode({ address });
    return code !== undefined && code !== '0x';
  };

  // ---------------------------------------------------------------- deployment

  const deploy = async (name: ArtifactName, args: unknown[] = []): Promise<Hex> => {
    const hash = await operatorWallet.deployContract({
      abi: ABIS[name] as unknown as Abi,
      bytecode: BYTECODE[name],
      args,
    });
    const receipt = await receiptOf(hash);
    if (!receipt.contractAddress) throw new Error(`Deploying ${name} did not return an address`);
    return lower(receipt.contractAddress);
  };
  const configure = async (name: ArtifactName, address: Hex, functionName: string, args: unknown[]) => {
    const hash = await operatorWallet.writeContract({ address, abi: CALL_ABIS[name], functionName, args });
    const receipt = await receiptOf(hash);
    if (receipt.status !== 'success') throw new Error(`Setting up ${name} failed at ${functionName}`);
  };

  interface Deployed {
    contracts: ContractAddresses;
    coins: Partial<Record<Currency, { address: Hex; feed: Hex }>>;
    demoCoins: boolean;
    startBlock: number;
  }

  /** The deployer becomes administrator of everything. In production that is a multisig with separate role holders. */
  async function deployAll(): Promise<Deployed> {
    const admin = operator.address;
    const startBlock = Number(await publicClient.getBlockNumber());
    const demoCoins = !config.chain.coins;
    const coins: Deployed['coins'] = { ...config.chain.coins };
    if (demoCoins) {
      for (const currency of CURRENCY_CODES) {
        const { name, coin, demoRate } = CURRENCIES[currency];
        coins[currency] = {
          address: await deploy('coin', [`Demo ${name}`, coin, currency, admin]),
          feed: await deploy('feed', [`${currency} / USD (demo)`, BigInt(toPrice(demoRate)), admin]),
        };
      }
    }
    const screening = await deploy('screening', [admin]);
    const fx = await deploy('fx', [admin, screening, config.fx.maxSpreadBps]);
    const settlement = await deploy('settlement', [admin, screening, admin, config.fees.bps]);
    const escrow = await deploy('escrow', [admin, settlement]);
    await configure('settlement', settlement, 'setEscrow', [escrow]);
    for (const [currency, { address, feed }] of Object.entries(coins)) {
      await configure('fx', fx, 'setCurrency', [address, feed, FEED_MAX_AGE, true]);
      const rate = isCurrency(currency) ? CURRENCIES[currency].demoRate : 1;
      const cap = Math.round(config.fees.capUsd / rate);
      await configure('settlement', settlement, 'setFeeCap', [address, BigInt(toMicro(cap))]);
    }
    const verifier = await deploy('verifier');
    const rules = await deploy('rules', [verifier, settlement, escrow, fx]);
    const template = await deploy('account', [rules]);
    const factory = await deploy('factory', [template]);
    const anchor = await deploy('anchor', [admin]);
    return {
      contracts: { screening, fx, settlement, escrow, factory, anchor },
      coins,
      demoCoins,
      startBlock,
    };
  }

  async function resolveDeployment(): Promise<Deployed> {
    const { contracts, coins, startBlock } = config.chain;
    if (contracts && coins) {
      for (const [name, address] of Object.entries(contracts)) {
        if (!(await hasCode(address)))
          throw new Error(`No ${name} contract at ${address} on chain ${chainId}`);
      }
      return { contracts, coins, demoCoins: false, startBlock };
    }
    const key = `deployment:${chainId}`;
    const remembered = await settings.get(key);
    if (remembered) {
      const deployed = JSON.parse(remembered) as Deployed;
      if (await hasCode(deployed.contracts.settlement)) return deployed;
      // Starting over on a fresh chain would leave a database full of payments that no contract knows.
      throw new Error(
        `The database belongs to the settlement contract at ${deployed.contracts.settlement}, but chain ` +
          `${chainId} has no such contract. Was the chain reset? Restore it. For the demo, start both from ` +
          'scratch: `docker compose down --volumes`, or delete apps/api/data/pglite in development.',
      );
    }
    log.info(`Deploying the contracts on chain ${chainId}`);
    const deployed = await deployAll();
    await settings.set(key, JSON.stringify(deployed));
    log.info(`Deployed: ${JSON.stringify(deployed)}`);
    return deployed;
  }

  const { contracts, coins: coinAddresses, demoCoins, startBlock } = await resolveDeployment();

  const coins: CoinInfo[] = [];
  for (const [currency, { address, feed }] of Object.entries(coinAddresses)) {
    const get = (functionName: string) =>
      publicClient.readContract({ address, abi: CALL_ABIS.coin, functionName }) as Promise<never>;
    const [symbol, name, decimals, version] = await Promise.all([
      get('symbol'),
      get('name'),
      get('decimals'),
      get('version').catch(() => '1' as never),
    ]);
    if (Number(decimals) !== 6)
      throw new Error(`The ${currency} coin has ${decimals} decimals; 6 are needed`);
    coins.push({
      currency: currency as Currency,
      symbol,
      name,
      address: lower(address),
      feed: lower(feed),
      version,
    });
  }
  const byCurrency = new Map(coins.map((coin) => [coin.currency, coin]));
  const byAddress = new Map(coins.map((coin) => [coin.address as string, coin.currency]));
  const coin = (currency: Currency): CoinInfo => {
    const found = byCurrency.get(currency);
    if (!found) throw new Error(`${currency} is not enabled on this network`);
    return found;
  };

  // ---------------------------------------------------------------- reading and sending

  const resolveTarget = (target: Target): { address: Hex; abi: Abi } => {
    if (typeof target === 'string') return { address: contracts[target], abi: CALL_ABIS[target] };
    if ('account' in target) return { address: target.account, abi: CALL_ABIS.account };
    if ('coin' in target) return { address: coin(target.coin).address, abi: CALL_ABIS.coin };
    return { address: coin(target.feed).feed, abi: CALL_ABIS.feed };
  };

  const parse = (logs: Log[]): ChainEvent[] =>
    parseEventLogs({ abi: ALL_EVENTS, logs }).map((entry) => {
      const { eventName, args } = entry as unknown as { eventName: string; args: Record<string, unknown> };
      return {
        name: eventName,
        args,
        address: lower(entry.address),
        txHash: entry.transactionHash!,
        blockNumber: Number(entry.blockNumber),
        logIndex: Number(entry.logIndex),
      };
    });

  const confirm = async (hash: Hex): Promise<ChainReceipt> => {
    const receipt = await receiptOf(hash);
    if (receipt.status !== 'success') throw new ChainRejection('Reverted', []);
    return { txHash: hash, blockNumber: Number(receipt.blockNumber), events: parse(receipt.logs) };
  };

  /** Wallets of liquidity providers and arbiters pay their own gas. The operator tops them up. */
  const fund = async (address: Address) => {
    const [gasPrice, balance] = await Promise.all([
      publicClient.getGasPrice(),
      publicClient.getBalance({ address }),
    ]);
    if (balance >= gasPrice * WALLET_GAS) return;
    const hash = await operatorWallet.sendTransaction({ to: address, value: gasPrice * WALLET_GAS * 4n });
    await publicClient.waitForTransactionReceipt({ hash });
  };

  // Two writes sent at the same moment would read the same nonce and one would fail: one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  };

  let halted: AppError | null = null;
  const send: ChainGateway['send'] = (target, functionName, args, as) =>
    serial(async () => {
      if (halted) throw halted;
      const wallet = as ? walletFor(as) : operatorWallet;
      if (as) await fund(wallet.account.address);
      const { address, abi } = resolveTarget(target);
      try {
        const { request } = await publicClient.simulateContract({
          address,
          abi,
          functionName,
          args,
          account: wallet.account,
          // Checked against the block the transaction would land in: on a quiet chain the latest one is out of date.
          blockTag: 'pending',
        });
        return await confirm(await wallet.writeContract(request as never));
      } catch (error) {
        const reverted =
          error instanceof BaseError
            ? error.walk((cause) => cause instanceof ContractFunctionRevertedError)
            : null;
        if (reverted instanceof ContractFunctionRevertedError) {
          throw new ChainRejection(
            reverted.data?.errorName ?? reverted.reason ?? 'Reverted',
            reverted.data?.args ?? [],
          );
        }
        throw error;
      }
    });

  const read = <T>(target: Target, functionName: string, args: readonly unknown[] = []) => {
    const { address, abi } = resolveTarget(target);
    return publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;
  };

  const rpc = (method: string, params: unknown[]) =>
    publicClient.request({ method, params } as never) as Promise<unknown>;

  const now = async (): Promise<number> => {
    // The time the next transaction would see. The latest block is not enough: on a quiet chain it can be old.
    const block = await publicClient.getBlock({ blockTag: 'pending' }).catch(() => publicClient.getBlock());
    return Number(block.timestamp);
  };
  const travelTo = async (seconds: number): Promise<void> => {
    if (!isLocal) throw new Error('Only a local chain can move its clock');
    await rpc('evm_setNextBlockTimestamp', [seconds]);
    await rpc('evm_mine', []);
  };

  return {
    info: {
      network: chainName,
      chainId,
      operator: lower(operator.address),
      explorerUrl: config.chain.explorerUrl ?? null,
      contracts,
      coins,
      demoCoins,
      startBlock,
    },
    coin,
    currencyOf: (token) => byAddress.get(token.toLowerCase()) ?? null,
    newWallet() {
      const key = generatePrivateKey();
      return { address: lower(privateKeyToAccount(key).address), privateKey: key };
    },
    addressOf: (key) => lower(privateKeyToAccount(key).address),
    signDigest: async (key, digest) => serializeSignature(await sign({ hash: digest, privateKey: key })),
    signQuote: (key, quote) =>
      privateKeyToAccount(key).signTypedData({
        domain: { name: 'Payvoy FX', version: '1', chainId, verifyingContract: contracts.fx },
        types: QUOTE_TYPES,
        primaryType: 'Quote',
        message: quoteForChain(quote),
      }),
    signTransfer(key, currency, transfer) {
      const { name, version, address } = coin(currency);
      const account = privateKeyToAccount(key);
      return account.signTypedData({
        domain: { name, version, chainId, verifyingContract: address },
        types: TRANSFER_TYPES,
        primaryType: 'TransferWithAuthorization',
        message: {
          from: account.address,
          to: transfer.to,
          value: BigInt(transfer.value),
          validAfter: BigInt(transfer.validAfter),
          validBefore: BigInt(transfer.validBefore),
          nonce: transfer.nonce,
        },
      });
    },
    read,
    send,
    async events(from, to, { accounts, holders }) {
      const range = { fromBlock: BigInt(from), toBlock: BigInt(to) };
      const fixed = [
        contracts.settlement,
        contracts.escrow,
        contracts.fx,
        contracts.factory,
        contracts.anchor,
        ...coins.map((entry) => entry.feed),
      ];
      const queries: Promise<Log[]>[] = [];
      const addresses = [...fixed, ...accounts];
      for (let i = 0; i < addresses.length; i += FILTER_SIZE) {
        queries.push(publicClient.getLogs({ ...range, address: addresses.slice(i, i + FILTER_SIZE) }));
      }
      // Transfers only of people we know: on a public chain a coin has millions of others.
      for (let i = 0; i < holders.length; i += FILTER_SIZE) {
        const some = holders.slice(i, i + FILTER_SIZE);
        for (const args of [{ from: some }, { to: some }]) {
          queries.push(
            publicClient.getLogs({
              ...range,
              address: coins.map((entry) => entry.address),
              event: TRANSFER_EVENT as never,
              args: args as never,
            }),
          );
        }
      }
      const unique = new Map<string, Log>();
      for (const entry of (await Promise.all(queries)).flat()) {
        unique.set(`${entry.blockNumber}:${entry.logIndex}`, entry);
      }
      return parse([...unique.values()]).sort(
        (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex,
      );
    },
    async find(target, eventName, args) {
      const [entry] = await publicClient.getContractEvents({
        ...resolveTarget(target),
        abi: ALL_EVENTS,
        eventName,
        args,
        fromBlock: BigInt(startBlock),
      });
      return entry ? { txHash: entry.transactionHash, blockNumber: Number(entry.blockNumber) } : null;
    },
    explain(reason) {
      try {
        const { errorName, args } = decodeErrorResult({ abi: ALL_ERRORS, data: reason });
        return explainRejection(errorName, args ?? []);
      } catch {
        return 'The coin refused the transfer.';
      }
    },
    blockNumber: async () => Number(await publicClient.getBlockNumber({ cacheTime: 0 })),
    blockHash: async (blockNumber) => {
      try {
        return (await publicClient.getBlock({ blockNumber: BigInt(blockNumber) })).hash;
      } catch (error) {
        if (error instanceof BlockNotFoundError) return null;
        throw error;
      }
    },
    blockTime: async (blockNumber) =>
      Number((await publicClient.getBlock({ blockNumber: BigInt(blockNumber) })).timestamp),
    now,
    balance: async (currency, holder) =>
      Number(await read<bigint>({ coin: currency }, 'balanceOf', [holder])),
    async mint(currency, to, amount) {
      if (!demoCoins) throw new Error('Real coins cannot be made here');
      return send({ coin: currency }, 'mint', [to, BigInt(amount)]);
    },
    travelTo,
    get halted() {
      return halted;
    },
    halt: (reason) => {
      halted = reason;
    },
    async catchUp() {
      if (!isLocal) return;
      const present = Math.floor(Date.now() / 1000);
      if ((await now()) < present - 30) await travelTo(present);
    },
  };
}

/** The quote as the contract's struct, with the big integers it expects. */
export function quoteForChain(quote: QuoteMessage) {
  return {
    maker: quote.maker,
    taker: quote.taker,
    sellToken: quote.sellToken,
    buyToken: quote.buyToken,
    sellAmount: BigInt(quote.sellAmount),
    buyAmount: BigInt(quote.buyAmount),
    validUntil: BigInt(quote.validUntil),
    quoteId: BigInt(quote.quoteId),
  };
}

export function explorerTxUrl(info: ChainInfo, txHash: string | null): string | null {
  return info.explorerUrl && txHash ? `${info.explorerUrl}/tx/${txHash}` : null;
}
