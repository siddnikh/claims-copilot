"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROLE_LABEL, ROLES, type Role } from "@/lib/auth/roles";

const ITEMS = ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }));

export function RoleSelect({ value, onChange, id, className }: { value: Role; onChange: (role: Role) => void; id?: string; className?: string }) {
  return (
    <Select items={ITEMS} value={value} onValueChange={(v) => v && onChange(v as Role)}>
      <SelectTrigger id={id} className={className} aria-label="Role">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ITEMS.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
