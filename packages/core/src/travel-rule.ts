import type { JsonObject } from './canonical.js';
import { EU_COUNTRIES, fromMicro } from './currencies.js';

/**
 * The "Travel Rule" (FATF recommendation 16): whoever moves digital money for a customer passes on who sends and who
 * receives it. The message follows IVMS101, the common data format between providers. It travels privately from
 * provider to provider and never touches the chain.
 */
export interface TravelParty {
  name: string;
  isPerson: boolean;
  country: string;
  address: string | null;
  registrationNo: string | null;
  account: string;
}

/** From which value the message is due, in US dollars, by the sender's country. Zero means always. */
export function travelRuleThreshold(country: string): number {
  if (EU_COUNTRIES.has(country)) return 0; // Regulation (EU) 2023/1113
  if (country === 'US') return 3000; // 31 CFR 1010.410(f)
  if (country === 'SG') return 1150; // MAS Notice PSN02: 1,500 Singapore dollars
  return 1000; // The FATF standard
}

function person(party: TravelParty): JsonObject {
  const address = {
    addressType: party.isPerson ? 'HOME' : 'BIZZ',
    addressLine: [party.address ?? 'On file with the provider'],
    country: party.country,
  };
  if (party.isPerson) {
    const parts = party.name.trim().split(/\s+/);
    return {
      naturalPerson: {
        name: {
          nameIdentifier: [
            {
              primaryIdentifier: parts[parts.length - 1]!,
              secondaryIdentifier: parts.slice(0, -1).join(' '),
              nameIdentifierType: 'LEGL',
            },
          ],
        },
        geographicAddress: [address],
        countryOfResidence: party.country,
      },
    };
  }
  return {
    legalPerson: {
      name: { nameIdentifier: [{ legalPersonName: party.name, legalPersonNameIdentifierType: 'LEGL' }] },
      geographicAddress: [address],
      ...(party.registrationNo
        ? {
            nationalIdentification: {
              nationalIdentifier: party.registrationNo,
              nationalIdentifierType: 'RAID',
            },
          }
        : {}),
      countryOfRegistration: party.country,
    },
  };
}

export function travelRuleMessage(input: {
  originator: TravelParty;
  beneficiary: TravelParty;
  amount: number;
  currency: string;
  reference: string;
  provider: string;
}): JsonObject {
  return {
    originator: { originatorPersons: [person(input.originator)], accountNumber: [input.originator.account] },
    beneficiary: {
      beneficiaryPersons: [person(input.beneficiary)],
      accountNumber: [input.beneficiary.account],
    },
    originatingVASP: {
      originatingVASP: {
        legalPerson: {
          name: {
            nameIdentifier: [{ legalPersonName: input.provider, legalPersonNameIdentifierType: 'LEGL' }],
          },
        },
      },
    },
    transfer: { amount: fromMicro(input.amount), currency: input.currency, reference: input.reference },
    payloadMetadata: { payloadVersion: '101.2023' },
  };
}
