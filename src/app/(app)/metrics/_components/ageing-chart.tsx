"use client";

import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

const config = { count: { label: "Open claims", color: "var(--chart-1)" } } satisfies ChartConfig;

export function AgeingChart({ data }: { data: { key: string; label: string; count: number; href: string }[] }) {
  const router = useRouter();
  return (
    <ChartContainer config={config} className="aspect-auto h-52 w-full" role="img" aria-label="Open claims by day of the 15-day clock">
      <BarChart data={data} margin={{ top: 20, left: -16, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideLabel={false} />} />
        <Bar
          dataKey="count"
          radius={4}
          isAnimationActive={false}
          className="cursor-pointer"
          onClick={(entry) => {
            const href = (entry as unknown as { payload?: { href?: string } }).payload?.href;
            if (href) router.push(href);
          }}
        >
          {data.map((d) => (
            <Cell key={d.key} fill={d.key === "over" ? "var(--destructive)" : "var(--color-count)"} />
          ))}
          <LabelList dataKey="count" position="top" className="fill-foreground tabular-nums" fontSize={11} />
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}
