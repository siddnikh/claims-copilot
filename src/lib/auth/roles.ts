// Shared by server and client. Server code must still check roles itself; UI checks only hide things.
export const ROLES = ["officer", "team_lead", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  officer: "Officer",
  team_lead: "Team lead",
  admin: "Admin",
};

// UX spec 5.3. Admin is deliberately not a decision-maker (separation of duties).
export const CAPABILITIES = {
  "claims.view": ["officer", "team_lead", "admin"],
  "claims.pick": ["officer", "team_lead"],
  "claims.decide": ["officer", "team_lead"],
  "claims.register": ["officer", "team_lead"],
  "claims.signoff": ["team_lead"],
  "claims.reassign": ["team_lead"],
  "claims.reopen": ["team_lead"],
  "claims.retry": ["team_lead", "admin"],
  "metrics.own": ["officer", "team_lead", "admin"],
  "metrics.team": ["team_lead", "admin"],
  "audit.view": ["team_lead", "admin"],
  "users.manage": ["admin"],
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof CAPABILITIES;

export function can(role: Role, capability: Capability): boolean {
  return (CAPABILITIES[capability] as readonly Role[]).includes(role);
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
