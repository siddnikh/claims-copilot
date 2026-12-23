import { can, type Role } from "@/lib/auth/roles";

export type NavItem = { href: string; label: string };

export function navFor(role: Role): NavItem[] {
  const items: NavItem[] = [{ href: "/claims", label: "Queue" }];
  if (can(role, "metrics.own")) items.push({ href: "/metrics", label: "Metrics" });
  if (can(role, "audit.view")) items.push({ href: "/audit", label: "Audit" });
  if (can(role, "users.manage")) items.push({ href: "/admin/users", label: "Users" });
  return items;
}

export const claimSearchHref = (query: string) => `/claims?q=${encodeURIComponent(query.trim())}`;
