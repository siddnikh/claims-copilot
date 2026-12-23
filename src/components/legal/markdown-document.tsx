import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { parseMarkdown, type Block, type Inline } from "@/lib/markdown";

function Inlines({ nodes }: { nodes: Inline[] }) {
  return nodes.map((node, i) => {
    switch (node.type) {
      case "text":
        return node.text;
      case "strong":
        return (
          <strong key={i} className="font-semibold text-foreground">
            <Inlines nodes={node.children} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inlines nodes={node.children} />
          </em>
        );
      case "code":
        return (
          <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
            {node.text}
          </code>
        );
      case "link":
        // Repo-relative links (../compliance.md) have no page in the app, so only absolute and site links stay clickable.
        if (!/^(https?:\/\/|\/)/.test(node.href)) return <Inlines key={i} nodes={node.children} />;
        return (
          <a key={i} href={node.href} className="font-medium text-primary underline underline-offset-4">
            <Inlines nodes={node.children} />
          </a>
        );
    }
  });
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case "heading":
      if (block.level === 1)
        return (
          <h1 className="text-3xl font-semibold tracking-tight text-balance">
            <Inlines nodes={block.children} />
          </h1>
        );
      if (block.level === 2)
        return (
          <h2 className="mt-4 text-xl font-semibold tracking-tight">
            <Inlines nodes={block.children} />
          </h2>
        );
      return (
        <h3 className="mt-2 text-base font-semibold">
          <Inlines nodes={block.children} />
        </h3>
      );
    case "paragraph":
      return (
        <p className="leading-7 text-pretty">
          <Inlines nodes={block.children} />
        </p>
      );
    case "quote":
      return (
        <blockquote className="border-l-2 pl-4 text-muted-foreground italic">
          <Inlines nodes={block.children} />
        </blockquote>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag className={`ml-6 space-y-2 leading-7 ${block.ordered ? "list-decimal" : "list-disc"}`}>
          {block.items.map((item, i) => (
            <li key={i}>
              <Inlines nodes={item} />
            </li>
          ))}
        </Tag>
      );
    }
    case "table":
      return (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                {block.header.map((cell, i) => (
                  <TableHead key={i}>
                    <Inlines nodes={cell} />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {block.rows.map((row, r) => (
                <TableRow key={r}>
                  {row.map((cell, c) => (
                    <TableCell key={c} className="align-top whitespace-normal">
                      <Inlines nodes={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      );
  }
}

export function MarkdownDocument({ source }: { source: string }) {
  return (
    <article className="flex flex-col gap-4 text-sm sm:text-base">
      {parseMarkdown(source).map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </article>
  );
}
