"use client";

import { useState } from "react";
import { format, isToday } from "date-fns";
import { BarChart3, Table2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorBanner } from "@/components/common/states";
import type { DailyStat } from "@/lib/types";
import { useAsync } from "@/hooks/use-async";
import { statsService } from "@/services";
import { Section } from "./section";

const volumeConfig = {
  received: { label: "Received", color: "var(--series-1)" },
  sent: { label: "Sent", color: "var(--series-2)" },
} satisfies ChartConfig;

const responseConfig = {
  hours: { label: "Avg. response", color: "var(--series-1)" },
} satisfies ChartConfig;

function formatMinutes(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function Legend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <ul className="flex gap-3 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

function StatsTable({ rows }: { rows: Array<DailyStat & { day: string }> }) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Email activity over the last 7 days</caption>
      <thead>
        <tr className="border-b text-left text-xs text-muted-foreground">
          <th scope="col" className="py-2 font-medium">Day</th>
          <th scope="col" className="py-2 text-right font-medium">Received</th>
          <th scope="col" className="py-2 text-right font-medium">Sent</th>
          <th scope="col" className="py-2 text-right font-medium">Avg. response</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((r) => (
          <tr key={r.date} className="border-b last:border-0">
            <th scope="row" className="py-2 text-left font-normal">{r.day}</th>
            <td className="py-2 text-right">{r.received}</td>
            <td className="py-2 text-right">{r.sent}</td>
            <td className="py-2 text-right">{formatMinutes(r.avgResponseMinutes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Volume and response time are different units, so they get two charts, never a dual axis. */
export function WeeklyActivity() {
  const stats = useAsync(() => statsService.getWeekly());
  const [asTable, setAsTable] = useState(false);

  const toggle = (
    <Button variant="ghost" size="xs" className="ml-auto text-muted-foreground" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
      <Table2 /> {asTable ? "Show charts" : "Show table"}
    </Button>
  );

  if (stats.status === "loading") {
    return (
      <Section title="This week">
        <div className="grid gap-4 rounded-xl border p-4 md:grid-cols-2" role="status" aria-label="Loading activity">
          <Skeleton className="h-48" />
          <Skeleton className="h-48" />
        </div>
      </Section>
    );
  }
  if (stats.status === "error") {
    return (
      <Section title="This week">
        <ErrorBanner title="Couldn't load activity" message={stats.error} actionLabel="Try again" onAction={stats.reload} />
      </Section>
    );
  }

  if (stats.data.length === 0) {
    return (
      <Section title="This week">
        <EmptyState
          className="rounded-xl border border-dashed py-10"
          icon={BarChart3}
          title="No activity to chart yet"
          description="Mail received, sent and your response times will show here in a later update."
        />
      </Section>
    );
  }

  const rows = stats.data.map((d) => ({
    ...d,
    day: isToday(new Date(d.date)) ? "Today" : format(new Date(d.date), "EEE"),
    hours: Math.round((d.avgResponseMinutes / 60) * 10) / 10,
  }));
  const totalReceived = rows.reduce((n, r) => n + r.received, 0);
  const totalSent = rows.reduce((n, r) => n + r.sent, 0);
  const avgResponse = rows.reduce((n, r) => n + r.avgResponseMinutes, 0) / rows.length;

  return (
    <Section title="This week" aside={toggle}>
      <div className="rounded-xl border p-4">
        {asTable ? (
          <StatsTable rows={rows} />
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            <figure>
              <figcaption className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-sm font-medium">Email volume</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {totalReceived} received · {totalSent} sent
                </span>
                <span className="ml-auto">
                  <Legend items={[{ label: "Received", color: "var(--series-1)" }, { label: "Sent", color: "var(--series-2)" }]} />
                </span>
              </figcaption>
              <ChartContainer config={volumeConfig} className="h-44 w-full">
                <BarChart data={rows} barGap={2} barCategoryGap="28%" accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.5} />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
                  <YAxis tickLine={false} axisLine={false} width={28} tickMargin={4} />
                  <ChartTooltip cursor={{ fillOpacity: 0.4 }} content={<ChartTooltipContent />} />
                  <Bar dataKey="received" fill="var(--color-received)" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="sent" fill="var(--color-sent)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ChartContainer>
            </figure>
            <figure>
              <figcaption className="mb-3 flex items-baseline gap-3">
                <span className="text-sm font-medium">Average response time</span>
                <span className="text-xs text-muted-foreground tabular-nums">{formatMinutes(avgResponse)} this week</span>
              </figcaption>
              <ChartContainer config={responseConfig} className="h-44 w-full">
                <LineChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.5} />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
                  <YAxis tickLine={false} axisLine={false} width={32} tickMargin={4} tickFormatter={(v: number) => `${v}h`} />
                  <ChartTooltip
                    cursor={{ strokeDasharray: "3 3" }}
                    content={
                      <ChartTooltipContent
                        formatter={(_, __, item) => (
                          <span className="flex w-full justify-between gap-4">
                            <span className="text-muted-foreground">Avg. response</span>
                            <span className="font-medium tabular-nums">
                              {formatMinutes((item.payload as DailyStat).avgResponseMinutes)}
                            </span>
                          </span>
                        )}
                      />
                    }
                  />
                  <Line
                    dataKey="hours"
                    type="linear"
                    stroke="var(--color-hours)"
                    strokeWidth={2}
                    dot={{ r: 4, fill: "var(--color-hours)", strokeWidth: 2, stroke: "var(--background)" }}
                    activeDot={{ r: 5 }}
                  />
                </LineChart>
              </ChartContainer>
            </figure>
          </div>
        )}
      </div>
    </Section>
  );
}
