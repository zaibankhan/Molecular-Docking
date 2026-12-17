"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  FlaskConical,
  CheckCircle2,
  XCircle,
  Clock,
  Dna,
  Activity,
  ArrowRight,
  Plus,
  RefreshCw,
  AlertCircle,
  AlignLeft,
  BarChart3,
  History,
  Settings,
  User,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth-provider";
import { getDockingHistory, getHealth, type ApiJob } from "@/lib/api";
import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth } from "@/components/auth/require-auth";
import { BackendConfigNotice } from "@/components/backend-config-notice";
import { StatCard } from "@/components/ui/stat-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, shortId } from "@/lib/utils";

function displayName(user: { email?: string | null; user_metadata?: Record<string, unknown> } | null) {
  const meta = (user?.user_metadata || {}) as Record<string, unknown>;
  const name = (meta.full_name || meta.name) as string | undefined;
  if (name && name.trim()) return name.trim().split(/\s+/)[0];
  const email = user?.email || "";
  if (email.includes("@")) return email.split("@")[0];
  return "Researcher";
}

const tools = [
  { href: "/docking", label: "Molecular Docking Workspace", description: "Prepare and submit docking jobs.", icon: FlaskConical },
  { href: "/sequence-lab?tool=blastp", label: "Protein BLAST", description: "Search protein sequences.", icon: Dna },
  { href: "/sequence-lab?tool=blastn", label: "Nucleotide BLAST", description: "Search nucleotide sequences.", icon: Activity },
  { href: "/sequence-lab?tool=msa", label: "Multiple Sequence Alignment (MSA)", description: "Align multiple sequences.", icon: AlignLeft },
  { href: "/results", label: "Results", description: "Review docking output and structures.", icon: BarChart3 },
  { href: "/history", label: "History", description: "Browse docking job records.", icon: History },
  { href: "/profile", label: "Profile", description: "View the current session profile.", icon: User },
  { href: "/settings", label: "Settings", description: "Manage preferences and session settings.", icon: Settings },
];

export default function DashboardPage() {
  const { user, session } = useAuth();
  const [health, setHealth] = useState<"checking" | "online" | "offline">("checking");
  const [jobs, setJobs] = useState<ApiJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [healthRes, historyRes] = await Promise.allSettled([
        getHealth(),
        getDockingHistory(session?.access_token || null, 100),
      ]);

      if (healthRes.status === "fulfilled") setHealth("online");
      else setHealth("offline");

      if (historyRes.status === "fulfilled") {
        setJobs(historyRes.value.jobs || []);
      } else {
        const msg = historyRes.reason instanceof Error ? historyRes.reason.message : "Failed to load docking history.";
        setError(msg);
        if (healthRes.status === "fulfilled") toast.error(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [session?.access_token]);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const total = jobs.length;
    const completed = jobs.filter((j) => j.status === "completed").length;
    const running = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
    const failed = jobs.filter((j) => j.status === "failed").length;
    return { total, completed, running, failed };
  }, [jobs]);

  const recent = useMemo(() => jobs.slice(0, 8), [jobs]);

  return (
    <RequireAuth>
      <AppShell
        title="Overview"
        subtitle="Monitor docking jobs, sequence analyses, and recent workspace activity."
        actions={
          <button className="btn-secondary !px-3" onClick={() => void load()} aria-label="Refresh">
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>
        }
      >
        <div className="space-y-6">
          <BackendConfigNotice />
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="text-sm text-brand-700 dark:text-brand-100 font-medium">Welcome back</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight">
                {displayName(user)}’s workspace
              </h2>
              <p className="mt-1 text-sm muted">
                {user
                  ? "Your authenticated MolDock workspace."
                  : "Public workspace preview. Personal records and protected backend actions require authentication."}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link href="/docking" className="btn-primary"><Plus size={16} /> New Molecular Docking</Link>
              <Link href="/history" className="btn-secondary">View History <ArrowRight size={16} /></Link>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200 flex items-start gap-3">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">Could not load dashboard data</div>
                <div className="mt-0.5">{error}</div>
                <div className="mt-1 text-xs opacity-80">Check NEXT_PUBLIC_API_URL and backend availability. Personal records require an authenticated session; backend authorization is not disabled.</div>
              </div>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="panel p-5"><Skeleton className="h-4 w-24" /><Skeleton className="mt-3 h-8 w-16" /><Skeleton className="mt-3 h-3 w-36" /></div>
              ))
            ) : (
              <>
                <StatCard label="Total docking jobs" value={error ? "—" : stats.total} icon={FlaskConical} note={error ? "History unavailable" : "All jobs for this account"} />
                <StatCard label="Completed" value={error ? "—" : stats.completed} icon={CheckCircle2} note={error ? "History unavailable" : "Finished successfully"} />
                <StatCard label="Running / queued" value={error ? "—" : stats.running} icon={Clock} note={error ? "History unavailable" : "Currently processing"} />
                <StatCard label="Failed" value={error ? "—" : stats.failed} icon={XCircle} note={error ? "History unavailable" : health === "online" ? "Backend online" : health === "offline" ? "Backend offline" : "Checking backend..."} />
              </>
            )}
          </div>

          <section>
            <div className="mb-4">
              <h3 className="text-base font-semibold">All tools</h3>
              <p className="mt-1 text-sm muted">Open a workspace. Protected backend capabilities may be unavailable without an authenticated session or a configured service.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {tools.map(({ href, label, description, icon: Icon }) => (
                <Link key={href} href={href} className="panel p-4 transition-colors hover:border-brand-500/40 hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100">
                    <Icon size={18} />
                  </div>
                  <div className="mt-3 font-medium">{label}</div>
                  <div className="mt-1 text-xs muted">{description}</div>
                </Link>
              ))}
            </div>
          </section>

          <div className="grid gap-6 xl:grid-cols-3">
            <div className="panel p-6 xl:col-span-2">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold">Quick actions</h3>
                  <p className="mt-1 text-sm muted">Start a new analysis or review existing work.</p>
                </div>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <Link href="/docking" className="group rounded-xl border p-4 hover:border-brand-500/40 hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"><FlaskConical size={18} /></div>
                    <div><div className="font-medium">New Molecular Docking</div><div className="text-xs muted">Submit a receptor and ligand job</div></div>
                  </div>
                </Link>
                <Link href="/sequence-lab?tool=blastp" className="group rounded-xl border p-4 hover:border-brand-500/40 hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-300"><Dna size={18} /></div>
                    <div><div className="font-medium">Protein BLAST</div><div className="text-xs muted">Search protein sequences</div></div>
                  </div>
                </Link>
                <Link href="/sequence-lab?tool=blastn" className="group rounded-xl border p-4 hover:border-brand-500/40 hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cyan-50 text-cyan-700 dark:bg-cyan-950/30 dark:text-cyan-300"><Activity size={18} /></div>
                    <div><div className="font-medium">Nucleotide BLAST</div><div className="text-xs muted">Search nucleotide sequences</div></div>
                  </div>
                </Link>
                <Link href="/sequence-lab?tool=msa" className="group rounded-xl border p-4 hover:border-brand-500/40 hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"><Dna size={18} /></div>
                    <div><div className="font-medium">Multiple Sequence Alignment</div><div className="text-xs muted">Align multiple FASTA sequences</div></div>
                  </div>
                </Link>
              </div>
            </div>

            <div className="panel p-6">
              <h3 className="text-base font-semibold">Recent projects</h3>
              <p className="mt-1 text-sm muted">Latest docking jobs from your account.</p>
              <div className="mt-4 space-y-3">
                {loading ? (
                  Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)
                ) : error ? (
                  <div className="rounded-lg border border-dashed p-5 text-sm muted text-center">
                    Job history is unavailable. Resolve the error above and refresh to try again.
                  </div>
                ) : jobs.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-5 text-sm muted text-center">
                    No projects yet.
                    <div className="mt-3"><Link href="/docking" className="btn-primary !py-2">Start New Docking</Link></div>
                  </div>
                ) : (
                  jobs.slice(0, 5).map((job) => (
                    <div key={job.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{shortId(job.id, 12)}</div>
                        <div className="text-xs muted">{formatDate(job.created_at)}</div>
                      </div>
                      <StatusBadge status={job.status} />
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="panel p-6">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div>
                <h3 className="text-base font-semibold">Recent docking activity</h3>
                <p className="mt-1 text-sm muted">Real job records from the Phase 2 backend history API.</p>
              </div>
              <Link href="/history" className="text-sm text-brand-700 hover:underline dark:text-brand-100">View all</Link>
            </div>

            {loading ? (
              <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
            ) : error ? (
              <div className="rounded-xl border border-dashed p-10 text-center text-sm muted">
                Recent activity is unavailable. Resolve the error above and refresh to try again.
              </div>
            ) : jobs.length === 0 ? (
              <div className="rounded-xl border border-dashed p-10 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"><FlaskConical size={22} /></div>
                <h4 className="mt-4 font-semibold">No docking jobs yet</h4>
                <p className="mt-2 text-sm muted max-w-md mx-auto">Your workspace is ready. Submit a receptor and ligand to run the real MolDock pipeline and track results here.</p>
                <div className="mt-5"><Link href="/docking" className="btn-primary">Start New Docking</Link></div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-3 pr-4 font-medium">Job ID</th>
                      <th className="py-3 pr-4 font-medium">Job type</th>
                      <th className="py-3 pr-4 font-medium">Date</th>
                      <th className="py-3 pr-4 font-medium">Status</th>
                      <th className="py-3 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((job) => (
                      <tr key={job.id} className="border-b last:border-0">
                        <td className="py-3 pr-4 font-mono text-xs">{shortId(job.id, 12)}</td>
                        <td className="py-3 pr-4">Molecular docking</td>
                        <td className="py-3 pr-4 muted">{formatDate(job.created_at)}</td>
                        <td className="py-3 pr-4"><StatusBadge status={job.status} /></td>
                        <td className="py-3">
                          <Link href={job.status === "completed" ? `/results?job=${encodeURIComponent(job.id)}` : `/docking?job=${encodeURIComponent(job.id)}`} className="text-brand-700 hover:underline dark:text-brand-100">
                            {job.status === "completed" ? "View results" : "View status"}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </AppShell>
    </RequireAuth>
  );
}
