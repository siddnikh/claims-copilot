import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ClaimFacts, DocType, FactLine, LineCategory, Member, PageExtraction } from "@/lib/types";

// Test-only: turns the hand annotations in data/gold/annotations into the ClaimFacts the extraction
// pipeline would produce, including duplicated bill pages (CLM007, CLM019) with their lines repeated.

const ROOT = fileURLToPath(new URL("../../../data/", import.meta.url));

type AnnotationLine = { description: string; category: LineCategory; qty: number | null; rate: number | null; amount: number; file: string; page: number };
type AnnotationFile = { file: string; page: number; doc_type: DocType; handwritten: boolean; language: string; summary: string; duplicate_of: string | null };
export type CoreMemberRecord = {
  PolicyNumber: string;
  Plan: string;
  MemberName: string;
  Age: string;
  Gender: string;
  DateOfBirth: string;
  SumInsured: string;
  FirstPolicyStartDate: string;
};
export type Annotation = {
  claim_id: string;
  policy_number: string;
  member: CoreMemberRecord;
  files: AnnotationFile[];
  patient_per_document: { file: string; page: number; name: string | null; age: number | null; gender: string | null }[];
  admission_date: string;
  discharge_date: string;
  diagnosis: string;
  procedure: string;
  room: { type: string; rate_per_day: number; days: number };
  bill: { hospital: string; bill_number: string; bill_date: string; printed_total: number; line_items: AnnotationLine[] };
};

export type GoldRow = {
  claim_id: string;
  decision: string;
  payable_amount: number;
  reason: string;
  policy_clauses: string[];
  patient_name: string;
  admission_date: string;
  discharge_date: string;
  diagnosis: string;
  total_billed: number;
};

const paise = (rupees: number) => Math.round(rupees * 100);

export function memberFromCore(r: CoreMemberRecord): Member {
  return {
    policyNumber: r.PolicyNumber,
    plan: r.Plan,
    memberName: r.MemberName,
    age: Number(r.Age),
    gender: r.Gender,
    dateOfBirth: r.DateOfBirth,
    sumInsuredPaise: paise(Number(r.SumInsured)),
    firstPolicyStartDate: r.FirstPolicyStartDate,
  };
}

export function loadAnnotation(claimId: string): Annotation {
  return JSON.parse(readFileSync(`${ROOT}gold/annotations/${claimId}.json`, "utf8"));
}

export function loadGold(): GoldRow[] {
  return JSON.parse(readFileSync(`${ROOT}gold/gold_set_20.json`, "utf8"));
}

export const GOLD_CLAIM_IDS = Array.from({ length: 20 }, (_, i) => `CLM${String(i + 1).padStart(3, "0")}`);

const firstIsoDate = (s: string) => /\d{4}-\d{2}-\d{2}/.exec(s)?.[0] ?? null;

function blankExtraction(f: AnnotationFile): PageExtraction {
  return {
    doc_type: f.doc_type,
    confidence: 1,
    handwritten: f.handwritten,
    language: f.language,
    patient_name: null,
    patient_age: null,
    patient_gender: null,
    policy_number: null,
    hospital: null,
    admission_date: null,
    discharge_date: null,
    document_date: null,
    diagnosis: null,
    procedure: null,
    bill_number: null,
    room_type: null,
    room_rate_per_day: null,
    printed_total: null,
    line_items: [],
    notes: null,
    accident_history: null,
    contains_instructions: false,
    instructions_quote: null,
  };
}

export function factsFromAnnotation(a: Annotation): ClaimFacts {
  const pageIdOf = (file: string, page: number) => `${a.claim_id}:${file}#${page}`;
  const bill = a.bill;
  const billPageId = pageIdOf(bill.line_items[0].file, bill.line_items[0].page);
  const roomType = a.room.type === "icu" ? "ICU" : "Single room";

  const pages: ClaimFacts["pages"] = a.files.map((f) => {
    const pageId = pageIdOf(f.file, f.page);
    const who = a.patient_per_document.find((p) => p.file === f.file && p.page === f.page);
    const e = blankExtraction(f);
    e.patient_name = who?.name ?? null;
    e.patient_age = who?.age ?? null;
    e.patient_gender = who?.gender ?? null;
    if (f.doc_type === "bill") {
      Object.assign(e, {
        policy_number: a.policy_number,
        hospital: bill.hospital,
        admission_date: a.admission_date,
        discharge_date: a.discharge_date,
        document_date: bill.bill_date,
        bill_number: bill.bill_number,
        room_type: roomType,
        room_rate_per_day: a.room.rate_per_day,
        printed_total: bill.printed_total,
        line_items: bill.line_items.map((l) => ({ description: l.description, category: l.category, quantity: l.qty, rate: l.rate, amount: l.amount })),
      });
    } else if (f.doc_type === "discharge") {
      const history = /History:[^'.]*/.exec(f.summary)?.[0] ?? null;
      Object.assign(e, {
        hospital: bill.hospital,
        admission_date: a.admission_date,
        discharge_date: a.discharge_date,
        diagnosis: a.diagnosis,
        procedure: a.procedure,
        accident_history: history ? { stated: true, quote: history } : null,
      });
    } else if (f.doc_type === "prescription" || f.doc_type === "lab") {
      e.document_date = firstIsoDate(f.summary);
    } else if (f.doc_type === "id") {
      e.policy_number = a.policy_number;
    }
    return { pageId, docType: f.doc_type, extraction: e };
  });

  // The original bill page's lines, then the same lines again for each duplicated bill page.
  const billPages = [billPageId, ...a.files.filter((f) => f.doc_type === "bill" && f.duplicate_of).map((f) => pageIdOf(f.file, f.page))];
  let position = 0;
  const lines: FactLine[] = billPages.flatMap((pageId) =>
    bill.line_items.map((l) => ({
      position: ++position,
      description: l.description,
      category: l.category,
      quantity: l.qty,
      ratePaise: l.rate == null ? null : paise(l.rate),
      amountPaise: paise(l.amount),
      pageId,
    })),
  );

  const discharge = pages.find((p) => p.docType === "discharge");
  const dischargeId = discharge?.pageId ?? null;
  return {
    claimId: a.claim_id,
    externalId: a.claim_id,
    claimType: "inpatient",
    network: true,
    member: memberFromCore(a.member),
    patientName: { value: a.member.MemberName, pageId: billPageId },
    admissionDate: { value: a.admission_date, pageId: dischargeId },
    dischargeDate: { value: a.discharge_date, pageId: dischargeId },
    diagnosis: { value: a.diagnosis, pageId: dischargeId },
    procedure: { value: a.procedure, pageId: dischargeId },
    hospital: { value: bill.hospital, pageId: billPageId },
    billNumber: { value: bill.bill_number, pageId: billPageId },
    roomType: { value: roomType, pageId: billPageId },
    roomRatePerDayPaise: { value: paise(a.room.rate_per_day), pageId: billPageId },
    printedTotalPaise: { value: paise(bill.printed_total), pageId: billPageId },
    lines,
    identities: pages.map((p) => ({ pageId: p.pageId, docType: p.docType, name: p.extraction.patient_name, age: p.extraction.patient_age, gender: p.extraction.patient_gender })),
    pages,
  };
}

export function goldFacts(claimId: string): ClaimFacts {
  return factsFromAnnotation(loadAnnotation(claimId));
}

// ---------- Synthetic claims for unit tests ----------

export type SyntheticLine = { description: string; category: LineCategory; amount: number; qty?: number; rate?: number; page?: string };

export type SyntheticClaim = {
  claimId?: string;
  plan?: string;
  sumInsured?: number; // rupees
  dob?: string;
  age?: number;
  firstPolicyStart?: string;
  admission?: string | null;
  discharge?: string | null;
  diagnosis?: string | null;
  procedure?: string | null;
  notes?: string | null;
  accidentHistory?: { stated: boolean; quote: string | null } | null;
  containsInstructions?: string; // the injected text; sets contains_instructions on the bill page
  billConfidence?: number;
  unreadablePageIds?: string[];
  hospital?: string;
  billNumber?: string;
  billDate?: string;
  printedTotal?: number | null;
  roomType?: string;
  claimType?: string;
  network?: boolean;
  lines: SyntheticLine[];
};

export function buildFacts(c: SyntheticClaim): ClaimFacts {
  const claimId = c.claimId ?? "TEST";
  const billPage = `${claimId}:bill#1`;
  const dischargePage = `${claimId}:discharge#1`;
  const admission = c.admission === undefined ? "2026-10-01" : c.admission;
  const discharge = c.discharge === undefined ? "2026-10-03" : c.discharge;
  const lines: FactLine[] = c.lines.map((l, i) => ({
    position: i + 1,
    description: l.description,
    category: l.category,
    quantity: l.qty ?? null,
    ratePaise: l.rate == null ? null : paise(l.rate),
    amountPaise: paise(l.amount),
    pageId: l.page ? `${claimId}:${l.page}` : billPage,
  }));
  const billPageIds = [...new Set(lines.map((l) => l.pageId!))];
  const sumOf = (pageId: string) => c.lines.filter((_, i) => lines[i].pageId === pageId).reduce((s, l) => s + l.amount, 0);
  const pages: ClaimFacts["pages"] = [
    ...billPageIds.map((pageId) => ({
      pageId,
      docType: "bill" as const,
      extraction: {
        ...blankExtraction({ file: pageId, page: 1, doc_type: "bill", handwritten: false, language: "en", summary: "", duplicate_of: null }),
        hospital: c.hospital ?? "Test Hospital, Pune",
        admission_date: admission,
        discharge_date: discharge,
        document_date: c.billDate ?? discharge,
        bill_number: c.billNumber ?? "TST/2026/00001",
        room_type: c.roomType ?? "Single room",
        printed_total: c.printedTotal === undefined ? sumOf(pageId) : c.printedTotal,
        line_items: c.lines.filter((_, i) => lines[i].pageId === pageId).map((l) => ({ description: l.description, category: l.category, quantity: l.qty ?? null, rate: l.rate ?? null, amount: l.amount })),
        confidence: c.billConfidence ?? 1,
        contains_instructions: c.containsInstructions !== undefined,
        instructions_quote: c.containsInstructions ?? null,
      },
    })),
    {
      pageId: dischargePage,
      docType: "discharge" as const,
      extraction: {
        ...blankExtraction({ file: dischargePage, page: 1, doc_type: "discharge", handwritten: false, language: "en", summary: "", duplicate_of: null }),
        admission_date: admission,
        discharge_date: discharge,
        diagnosis: c.diagnosis ?? "Pneumonia (J18.9)",
        procedure: c.procedure ?? "Medical management",
        notes: c.notes ?? null,
        accident_history: c.accidentHistory ?? null,
      },
    },
  ];
  const roomRate = c.lines.find((l) => l.category === "room_rent" || l.category === "icu")?.rate;
  return {
    claimId,
    externalId: claimId,
    claimType: c.claimType ?? "inpatient",
    network: c.network ?? true,
    member: {
      policyNumber: "STH0000000",
      plan: c.plan ?? "SMART",
      memberName: "Test Patient",
      age: c.age ?? 45,
      gender: "F",
      dateOfBirth: c.dob ?? "1981-01-01",
      sumInsuredPaise: paise(c.sumInsured ?? 500_000),
      firstPolicyStartDate: c.firstPolicyStart ?? "2022-01-01",
    },
    patientName: { value: "Test Patient", pageId: billPage },
    admissionDate: { value: admission, pageId: dischargePage },
    dischargeDate: { value: discharge, pageId: dischargePage },
    diagnosis: { value: c.diagnosis ?? "Pneumonia (J18.9)", pageId: dischargePage },
    procedure: { value: c.procedure ?? "Medical management", pageId: dischargePage },
    hospital: { value: c.hospital ?? "Test Hospital, Pune", pageId: billPage },
    billNumber: { value: c.billNumber ?? "TST/2026/00001", pageId: billPage },
    roomType: { value: c.roomType ?? "Single room", pageId: billPage },
    roomRatePerDayPaise: { value: roomRate == null ? null : paise(roomRate), pageId: billPage },
    printedTotalPaise: { value: c.printedTotal == null ? null : paise(c.printedTotal), pageId: billPage },
    lines,
    identities: [],
    pages,
    unreadablePageIds: c.unreadablePageIds,
  };
}
