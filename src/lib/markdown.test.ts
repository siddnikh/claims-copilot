import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { inlineText, parseInline, parseMarkdown } from "./markdown";

describe("parseInline", () => {
  test("bold, italic, code and links", () => {
    expect(parseInline("a **b** *c* `d` [e](https://x.y)")).toEqual([
      { type: "text", text: "a " },
      { type: "strong", children: [{ type: "text", text: "b" }] },
      { type: "text", text: " " },
      { type: "em", children: [{ type: "text", text: "c" }] },
      { type: "text", text: " " },
      { type: "code", text: "d" },
      { type: "text", text: " " },
      { type: "link", href: "https://x.y", children: [{ type: "text", text: "e" }] },
    ]);
  });

  test("leaves placeholders in curly braces as text", () => {
    expect(inlineText(parseInline("Contact {name} at {email}"))).toBe("Contact {name} at {email}");
  });
});

describe("parseMarkdown", () => {
  test("headings, joined paragraphs, lists and tables", () => {
    const blocks = parseMarkdown(
      ["# Title", "", "line one", "line two", "", "1. first", "2. second", "", "| A | B |", "|---|---|", "| 1 | 2 |"].join("\n"),
    );
    expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "list", "table"]);
    const para = blocks[1];
    expect(para.type === "paragraph" && inlineText(para.children)).toBe("line one line two");
    const list = blocks[2];
    expect(list.type === "list" && list.ordered && list.items.length).toBe(2);
    const table = blocks[3];
    expect(table.type === "table" && table.rows.length).toBe(1);
  });

  test("the legal drafts parse and carry the draft notice", () => {
    for (const file of ["officer-terms.md", "privacy-notice.md"]) {
      const source = readFileSync(path.join(import.meta.dir, "../../docs/legal", file), "utf8");
      const blocks = parseMarkdown(source);
      expect(blocks[0].type).toBe("heading");
      const text = blocks.map((b) => ("children" in b ? inlineText(b.children) : "")).join(" ");
      expect(text).toContain("Draft, not legal advice");
    }
  });
});
