"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Download,
  ExternalLink,
  History,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth } from "@/components/auth/require-auth";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAuth } from "@/components/auth-provider";
import { downloadJobFile, getDockingHistory, getDockingResults, type ApiJob } from "@/lib/api";
import { formatAffinity, formatDate, shortId } from "@/lib/utils";

type DateField = "created_at" | "finished_at" | "updated_at";

type EnrichedJob = ApiJob & {
  receptorName: string | null;
  ligandName: string | null;
  affinity: number | null;
  downloads: Record<string, string>;
  detailError: string | null;
};

type ResultRow = Record<string, unknown>;

function asRecord(value: unknown): ResultRow {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ResultRow) : {};
}

function nameFromSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  if (!clean) return null;
  if (clean.startsWith("PDB:")) return clean;
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

function truncate(text: string, max = 42) {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function detailValueOrDash(value: string | null, title?: string | null) {
  if (!value) return <span className="muted" title={title || undefined}>—</span>;
  return <span title={title || value}>{truncate(value)}</span>;
}

export default function HistoryPage() {
  const { session } = useAuth();
  const token = session?.access_token || null;

  const [jobs, setJobs] = useState<EnrichedJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [dateField, setDateField] = useState<DateField>("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [downloading, setDownloading] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const history = await getDockingHistory(token, 100);
      const baseJobs = Array.isArray(history.jobs) ? history.jobs : [];
      const detailJobs = baseJobs.filter((job) => job.has_results || job.status === "completed");

      const detailResults = await Promise.allSettled(
        detailJobs.map((job) => getDockingResults(job.id, token))
      );
      const byId = new Map<string, { job: EnrichedJob }>();
      detailResults.forEach((result, index) => {
        const job = detailJobs[index];
        if (result.status !== "fulfilled") {
          const reason = result.reason;
          const message = reason instanceof Error ? reason.message : "Result details unavailable.";
          byId.set(job.id, {
            job: {
              ...job,
              receptorName: null,
              ligandName: null,
              affinity: null,
              downloads: {},
              detailError: message,
            },
          });
          return;
        }
        const data = result.value;
        const resultRoot = asRecord(data.results);
        const receptor = asRecord(resultRoot.receptor);
        const ligand = asRecord(resultRoot.ligand);
        const docking = asRecord(resultRoot.docking);
        const best = asRecord(docking.best_pose);
        const downloads = data.downloads && typeof data.downloads === "object" ? data.downloads : {};
        const affinity = typeof best.affinity_kcal_mol === "number" && Number.isFinite(best.affinity_kcal_mol)
          ? best.affinity_kcal_mol
          : null;
        byId.set(job.id, {
          job: {
            ...job,
            receptorName: nameFromSource(receptor.source ?? receptor.name ?? receptor.input),
            ligandName: nameFromSource(ligand.input ?? ligand.name ?? ligand.canonical_smiles),
            affinity,
            downloads,
            detailError: null,
          },
        });
      });

      setJobs(baseJobs.map((job) => byId.get(job.id)?.job || {
        ...job,
        receptorName: null,
        ligandName: null,
        affinity: null,
        downloads: {},
        detailError: null,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load docking history.";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = jobs.filter((job) => {
      if (status !== "all" && job.status !== status) return false;
      if (!q) return true;
      return [job.id, job.receptorName, job.ligandName, job.status]
        .some((value) => typeof value === "string" && value.toLowerCase().includes(q));
    });
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      const av = a[dateField] || a.created_at || "";
      const bv = b[dateField] || b.created_at || "";
      return (new Date(av).getTime() - new Date(bv).getTime()) * dir;
    });
    return list;
  }, [jobs, query, status, dateField, sortDir]);

  const statusOptions = useMemo(() => {
    const values = new Set(jobs.map((job) => job.status).filter(Boolean));
    return ["all", ...Array.from(values).sort()];
  }, [jobs]);

  async function downloadReport(job: EnrichedJob) {
    const path = job.downloads["report.md"];
    if (!path) {
      toast.error("No backend report is available for this job.");
      return;
    }
    setDownloading(job.id);
    try {
      await downloadJobFile(path, `${job.id}-report.md`, token);
      toast.success("Report downloaded.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Report download failed.";
      toast.error(message);
    } finally {
      setDownloading(null);
    }
  }

  return (
    <RequireAuth>
      <AppShell
        title="Docking History"
        subtitle="Search and review every docking job belonging to your account."
        actions={
          <button className="btn-secondary !px-3" onClick={() => void load()} aria-label="Refresh history">
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>
        }
      >
        <div className="space-y-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="text-sm text-brand-700 dark:text-brand-100 font-medium">Workspace archive</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight">Docking jobs</h2>
              <p className="mt-1 text-sm muted">
                Records are loaded from the authenticated backend history endpoint and enriched from completed result files.
              </p>
            </div>
            <Link href="/docking" className="btn-primary">New docking job</Link>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200 flex items-start gap-3">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">
                  {error.includes("Authentication failed")
                    ? "Authentication failed"
                    : error.includes("not configured") || error.includes("is invalid")
                      ? "Configuration required"
                      : "Backend unavailable"}
                </div>
                <div className="mt-0.5">{error}</div>
              </div>
            </div>
          )}

          <div className="panel p-4">
            <div className="grid gap-3 md:grid-cols-[1fr_180px_180px_auto_auto]">
              <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  className="input !pl-9"
                  placeholder="Search job ID, receptor, or ligand..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
                {statusOptions.map((value) => (
                  <option key={value} value={value}>{value === "all" ? "All statuses" : value}</option>
                ))}
              </select>
              <select className="input" value={dateField} onChange={(e) => setDateField(e.target.value as DateField)} aria-label="Sort by date field">
                <option value="created_at">Date created</option>
                <option value="finished_at">Date completed</option>
                <option value="updated_at">Date updated</option>
              </select>
              <button
                className="btn-secondary !px-3"
                onClick={() => setSortDir((d) => d === "asc" ? "desc" : "asc")}
                title={sortDir === "asc" ? "Oldest first" : "Newest first"}
              >
                {sortDir === "asc" ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                <span className="hidden sm:inline">{sortDir === "asc" ? "Oldest" : "Newest"}</span>
              </button>
              {(query || status !== "all") && (
                <button className="btn-secondary !px-3" onClick={() => { setQuery(""); setStatus("all"); }}>
                  <X size={16} /> Clear
                </button>
              )}
            </div>
            {!loading && !error && (
              <div className="mt-3 text-xs muted">
                {filtered.length} of {jobs.length} job(s)
              </div>
            )}
          </div>

          <div className="panel overflow-hidden">
            {loading ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
              </div>
            ) : error ? (
              <div className="p-12 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                  <AlertCircle size={22} />
                </div>
                <h3 className="mt-4 font-semibold">History could not be loaded</h3>
                <p className="mt-2 text-sm muted">Resolve the issue above and refresh to load your docking jobs.</p>
                <button className="btn-secondary mt-5" onClick={() => void load()}>Try again</button>
              </div>
            ) : filtered.length === 0 ? (
              <div className="p-12 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800">
                  <History size={22} />
                </div>
                <h3 className="mt-4 font-semibold">{jobs.length === 0 ? "No docking jobs yet" : "No matching jobs"}</h3>
                <p className="mt-2 text-sm muted max-w-md mx-auto">
                  {jobs.length === 0
                    ? "Submit a receptor and ligand to create your first real MolDock job."
                    : "Adjust the search or status filter to find a job."}
                </p>
                <div className="mt-5">
                  {jobs.length === 0 ? (
                    <Link href="/docking" className="btn-primary">Start docking</Link>
                  ) : (
                    <button className="btn-secondary" onClick={() => { setQuery(""); setStatus("all"); }}>Clear filters</button>
                  )}
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1080px] text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="py-3 px-4 font-medium">Job ID</th>
                      <th className="py-3 pr-4 font-medium">Receptor</th>
                      <th className="py-3 pr-4 font-medium">Ligand</th>
                      <th className="py-3 pr-4 font-medium">Created</th>
                      <th className="py-3 pr-4 font-medium">Completed</th>
                      <th className="py-3 pr-4 font-medium">Status</th>
                      <th className="py-3 pr-4 font-medium">Affinity</th>
                      <th className="py-3 pr-4 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((job) => (
                      <tr key={job.id} className="border-b last:border-0 align-top">
                        <td className="py-3 px-4 font-mono text-xs" title={job.id}>{shortId(job.id, 14)}</td>
                        <td className="py-3 pr-4">{detailValueOrDash(job.receptorName, job.detailError)}</td>
                        <td className="py-3 pr-4">{detailValueOrDash(job.ligandName, job.detailError)}</td>
                        <td className="py-3 pr-4 muted">{formatDate(job.created_at)}</td>
                        <td className="py-3 pr-4 muted">{formatDate(job.finished_at)}</td>
                        <td className="py-3 pr-4"><StatusBadge status={job.status} /></td>
                        <td className="py-3 pr-4 font-medium">{formatAffinity(job.affinity)}</td>
                        <td className="py-3 pr-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-100"
                              href={job.status === "completed" || job.has_results
                                ? `/results?job=${encodeURIComponent(job.id)}`
                                : `/docking?job=${encodeURIComponent(job.id)}`}
                            >
                              {job.status === "completed" || job.has_results ? "View results" : "View status"}
                              <ExternalLink size={13} />
                            </Link>
                            <Link
                              className="inline-flex items-center gap-1 text-slate-600 hover:underline dark:text-slate-300"
                              href={`/docking?job=${encodeURIComponent(job.id)}`}
                            >
                              Reopen
                            </Link>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-slate-600 disabled:opacity-40 hover:underline dark:text-slate-300"
                              onClick={() => void downloadReport(job)}
                              disabled={!job.downloads["report.md"] || downloading === job.id}
                              title={job.downloads["report.md"] ? "Download backend report.md" : "No backend report available"}
                            >
                              <Download size={13} /> Report
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <p className="text-xs muted">
            Receptor, ligand, affinity, and download links are read from each job&apos;s backend result payload. Unavailable values remain blank rather than being shown as zero.
          </p>
        </div>
      </AppShell>
    </RequireAuth>
  );
}
