import type { LucideIcon } from "lucide-react";

export function StatCard({
  label,
  value,
  icon: Icon,
  note,
}: {
  label: string;
  value: string | number;
  icon: LucideIcon;
  note?: string;
}) {
  return (
    <div className="panel p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm muted">{label}</div>
          <div className="mt-2 text-2xl font-semibold tracking-tight">{value}</div>
          {note && <div className="mt-2 text-xs muted">{note}</div>}
        </div>
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100">
          <Icon size={18} />
        </div>
      </div>
    </div>
  );
}
