export function RemainingBar({ remaining, total }: { remaining: number; total: number }) {
  const pct = total > 0 ? Math.round((remaining / total) * 100) : 0;
  const tone = pct <= 10 ? "bg-red-600" : pct <= 25 ? "bg-amber-500" : "bg-emerald-600";
  return (
    <div className="flex items-center gap-2" aria-label={`${remaining} of ${total} tickets left`}>
      <div className="hidden h-2 w-20 overflow-hidden rounded bg-slate-200 sm:block" aria-hidden>
        <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="whitespace-nowrap tabular-nums">
        {remaining}
        <span className="text-slate-500">/{total}</span>
      </span>
    </div>
  );
}
