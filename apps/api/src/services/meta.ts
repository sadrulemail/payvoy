import { CURRENCIES } from '@payvoy/core';
import { API_VERSION } from '../lib/version.js';
import { demoAccounts } from '../seed/accounts.js';
import type { Context } from './util.js';

/** What this installation is: its network, contracts, coins and fees, and what it offers. */
export async function describeInstallation({ config, chain, db }: Context) {
  const { network, chainId, explorerUrl, contracts, coins, demoCoins, operator } = chain.info;
  return {
    version: API_VERSION,
    network: { name: network, chainId, explorerUrl, demo: demoCoins, operator },
    contracts,
    coins: coins.map(({ currency, symbol, name, address, version }) => ({
      currency,
      currencyName: CURRENCIES[currency].name,
      symbol,
      name,
      address,
      version,
    })),
    fees: { bps: config.fees.bps, capUsd: config.fees.capUsd, maxSpreadBps: config.fx.maxSpreadBps },
    hostedKeys: config.hostedKeys,
    demo: config.demoMode ? await demoAccounts(db) : null,
  };
}
