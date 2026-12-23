"use client";

import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

// One hue in four steps (chart-1 to chart-4), darkest for the stage the officer controls most.
const config = {
  reading: { label: "Reading pages", color: "var(--chart-3)" },
  waiting: { label: "Waiting for an officer", color: "var(--chart-4)" },
  handling: { label: "Officer handling", color: "var(--chart-1)" },
  core: { label: "Core confirmation", color: "var(--chart-2)" },
} satisfies ChartConfig;

export type StageDatum = { day: string; label: string; href: string; reading: number | null; waiting: number | null; handling: number | null; core: number | null };

export function StageChart({ data }: { data: StageDatum[] }) {
  const router = useRouter();
  const open = (entry: unknown) => {
    const href = (entry as { payload?: { href?: string } }).payload?.href;
    if (href) router.push(href);
  };
  return (
    <ChartContainer config={config} className="aspect-auto h-60 w-full" role="img" aria-label="Average hours per stage, by day of decision">
      <BarChart data={data} margin={{ left: -8, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
        <YAxis tickLine={false} axisLine={false} width={48} unit=" h" />
        <ChartTooltip content={<ChartTooltipContent formatter={(v, name) => `${config[name as keyof typeof config]?.label ?? name}: ${Number(v).toFixed(1)} h`} />} />
        <ChartLegend content={<ChartLegendContent />} />
        {(Object.keys(config) as (keyof typeof config)[]).map((k, i, all) => (
          <Bar key={k} dataKey={k} stackId="stages" isAnimationActive={false} fill={`var(--color-${k})`} radius={i === all.length - 1 ? [4, 4, 0, 0] : 0} className="cursor-pointer" onClick={open} />
        ))}
      </BarChart>
    </ChartContainer>
  );
}
