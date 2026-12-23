// Shared by the table and its loading skeleton, so the skeleton has the real column widths.
export const COLUMNS = [
  { key: "claim", label: "Claim", width: "w-28" },
  { key: "patient", label: "Patient", width: "w-40" },
  { key: "plan", label: "Plan", width: "w-20" },
  { key: "hospital", label: "Hospital", width: "w-40" },
  { key: "billed", label: "Billed", width: "w-24", align: "right" },
  { key: "proposed", label: "Proposed", width: "w-40" },
  { key: "flags", label: "Flags", width: "w-24" },
  { key: "age", label: "Age", width: "w-28" },
  { key: "status", label: "Status", width: "w-64" },
  { key: "assignee", label: "Assignee", width: "w-32" },
] as const;
