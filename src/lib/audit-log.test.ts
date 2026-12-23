import { describe, expect, test } from "bun:test";
import { actorLabel, auditCsv, auditSearch, auditSentence, parseAuditQuery, type AuditRow } from "./audit-log";

describe("audit log helpers", () => {
  test("plain sentences, with a fallback for unknown types", () => {
    expect(auditSentence("claim.adjudicated", { decision: "partial", payablePaise: 2_400_000 })).toBe("Copilot proposed partial payment, payable ₹24,000");
    expect(auditSentence("chat.asked", { question: "Why?", refused: true })).toBe('Asked the claim chat: "Why?" (no source found)');
    expect(auditSentence("officer.signoff_given", {})).toBe("Officer signoff given");
  });

  test("actors", () => {
    const names = new Map([["u1", "Arjun Rao"]]);
    expect(actorLabel("officer:u1", names)).toBe("Arjun Rao");
    expect(actorLabel("officer:gone", names)).toBe("Unknown user");
    expect(actorLabel("core", names)).toBe("Core system");
  });

  test("CSV escapes quotes and neutralises spreadsheet formulas", () => {
    const row: AuditRow = { id: "e1", seq: 7, createdAt: "2026-12-23T10:00:00.000Z", actor: "officer:u1", actorName: "Arjun Rao", type: "chat.asked", sentence: 'Asked "x", then y', claimId: "c1", claimRef: "CLM013", payload: { question: "=HYPERLINK(\"evil\")" }, hash: "ab" };
    const [header, line] = auditCsv([row]).trim().split("\r\n");
    expect(header).toBe("seq,time_utc,actor,actor_name,type,event,claim_reference,claim_id,payload,hash");
    expect(line).toBe('7,2026-12-23T10:00:00.000Z,officer:u1,Arjun Rao,chat.asked,"Asked ""x"", then y",CLM013,c1,"{""question"":""=HYPERLINK(\\""evil\\"")""}",ab');
    expect(auditCsv([{ ...row, sentence: "=1+1" }])).toContain(",'=1+1,");
  });

  test("query parsing drops anything unexpected", () => {
    const q = parseAuditQuery(new URLSearchParams("actor=officer:u1&type=claim.&claim=CLM013&from=2026-12-01&to=bad&cursor=-3&x=1"));
    expect(q).toEqual({ actor: "officer:u1", type: "claim.", claim: "CLM013", from: "2026-12-01", to: undefined, cursor: undefined });
    expect(parseAuditQuery({ actor: "officer:'; drop" }).actor).toBeUndefined();
    expect(auditSearch(q, { format: "csv" })).toBe("actor=officer%3Au1&type=claim.&claim=CLM013&from=2026-12-01&format=csv");
  });
});
