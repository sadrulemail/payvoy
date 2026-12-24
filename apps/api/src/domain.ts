import type { OrgKind, Role } from '@payvoy/core';

/** Who is calling: a signed-in person, or a system holding one of the organisation's API keys. */
export interface Actor {
  userId: string;
  name: string;
  role: Role;
  orgId: string;
  orgName: string;
  orgKind: OrgKind;
  country: string;
  apiKeyId?: string;
  /** Set for a key that belongs to a software agent. */
  agentId?: string;
}
