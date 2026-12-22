"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Upload,
  Box,
  Play,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Download,
  Beaker,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { UploadedReceptorIntegrityCheck } from "@/components/docking/uploaded-receptor-integrity-check";
import { BackendConfigNotice } from "@/components/backend-config-notice";
import { StatusBadge } from "@/components/ui/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/components/auth-provider";
import {
  downloadJobFile,
  getDockingResults,
  getDockingStatus,
  submitDocking,
  resolveLigandName,
  type ApiJob,
  type DockingResultsResponse,
} from "@/lib/api";
import { formatDate, shortId } from "@/lib/utils";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

type ReceptorMode = "upload" | "pdb_id";
type LigandMode = "upload" | "smiles" | "name";

function fmtBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isValidPdbId(value: string) {
  return /^[A-Za-z0-9]{4}$/.test(value.trim());
}

function parseTriplet(value: string): [number, number, number] | null {
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2]];
}

function getResultSummary(data: DockingResultsResponse | null) {
  const docking = (data?.results?.docking as Record<string, unknown> | undefined) || undefined;
  const best = (docking?.best_pose as Record<string, unknown> | undefined) || undefined;
  const poses: Array<Record<string, unknown>> = Array.isArray(docking?.poses)
    ? (docking.poses as Array<Record<string, unknown>>).map((pose: Record<string, unknown>) => ({
        ...pose,
        rmsd_lb: pose.rmsd_lower_bound ?? pose.rmsd_lb,
        rmsd_ub: pose.rmsd_upper_bound ?? pose.rmsd_ub,
      }))
    : [];
  const interactions = Array.isArray(data?.results?.interactions) ? (data?.results?.interactions as Array<Record<string, unknown>>) : [];
  return { docking, best, poses, interactions };
}

export function DockingWorkspace() {
  const { session } = useAuth();
  const params = useSearchParams();
  const initialJobId = params.get("job") || "";

  const [receptorMode, setReceptorMode] = useState<ReceptorMode>("upload");
  const [receptorFile, setReceptorFile] = useState<File | null>(null);
  const [pdbId, setPdbId] = useState("");

  const [ligandMode, setLigandMode] = useState<LigandMode>("smiles");
  const [ligandFile, setLigandFile] = useState<File | null>(null);
  const [smiles, setSmiles] = useState("");
  const [compoundName, setCompoundName] = useState("");
  const [resolvingLigand, setResolvingLigand] = useState(false);

  const [boxCenter, setBoxCenter] = useState("");
  const [boxSize, setBoxSize] = useState("20,20,20");
  const [exhaustiveness, setExhaustiveness] = useState("16");
  const [numModes, setNumModes] = useState("9");
  const [seed, setSeed] = useState("42");
  const [ph, setPh] = useState("7.4");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [job, setJob] = useState<ApiJob | null>(initialJobId ? { id: initialJobId, status: "queued" } : null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [results, setResults] = useState<DockingResultsResponse | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const token = session?.access_token || null;

  const receptorStatus = useMemo(() => {
    if (receptorMode === "upload") {
      if (!receptorFile) return { ok: false, text: "No receptor file selected." };
      return { ok: true, text: `Ready: ${receptorFile.name} (${fmtBytes(receptorFile.size)})` };
    }
    if (!pdbId.trim()) return { ok: false, text: "Enter a 4-character PDB ID." };
    if (!isValidPdbId(pdbId)) return { ok: false, text: "PDB ID must be 4 letters/numbers (e.g. 1CRN)." };
    return { ok: true, text: `PDB ID: ${pdbId.trim().toUpperCase()}` };
  }, [receptorMode, receptorFile, pdbId]);

  const ligandStatus = useMemo(() => {
    if (ligandMode === "upload") {
      if (!ligandFile) return { ok: false, text: "No ligand file selected." };
      return { ok: true, text: `Ready: ${ligandFile.name} (${fmtBytes(ligandFile.size)})` };
    }
    if (ligandMode === "smiles") {
      if (!smiles.trim()) return { ok: false, text: "Enter a SMILES string." };
      return { ok: true, text: `SMILES provided (${smiles.trim().length} chars).` };
    }
    if (!compoundName.trim()) return { ok: false, text: "Enter a compound name." };
    return { ok: true, text: `Compound name: ${compoundName.trim()}` };
  }, [ligandMode, ligandFile, smiles, compoundName]);

  const validate = useCallback((): string | null => {
    if (receptorMode === "upload") {
      if (!receptorFile) return "Select a receptor PDB file or use a PDB ID.";
      const name = receptorFile.name.toLowerCase();
      if (!name.endsWith(".pdb")) return "Receptor file must be a .pdb file.";
      if (receptorFile.size === 0) return "Selected receptor file is empty.";
      if (receptorFile.size > MAX_UPLOAD_BYTES) return `Receptor file exceeds ${fmtBytes(MAX_UPLOAD_BYTES)} limit.`;
    } else {
      if (!isValidPdbId(pdbId)) return "Enter a valid 4-character PDB ID.";
    }

    if (ligandMode === "upload") {
      if (!ligandFile) return "Select a ligand SDF/MOL file or provide SMILES/name.";
      const name = ligandFile.name.toLowerCase();
      if (!name.endsWith(".sdf") && !name.endsWith(".mol")) return "Ligand file must be .sdf or .mol.";
      if (ligandFile.size === 0) return "Selected ligand file is empty.";
      if (ligandFile.size > MAX_UPLOAD_BYTES) return `Ligand file exceeds ${fmtBytes(MAX_UPLOAD_BYTES)} limit.`;
    } else if (ligandMode === "smiles") {
      if (!smiles.trim()) return "Enter a SMILES string.";
      if (smiles.trim().length > 2000) return "SMILES input is too long.";
    } else {
      if (!compoundName.trim()) return "Enter a compound name.";
      if (compoundName.trim().length < 2) return "Compound name is too short.";
    }

    if (boxCenter.trim()) {
      const c = parseTriplet(boxCenter);
      if (!c) return "Box center must be three comma-separated numbers (x,y,z).";
    }
    const s = parseTriplet(boxSize);
    if (!s) return "Box size must be three comma-separated numbers (x,y,z).";
    if (s.some((v) => v <= 0)) return "Box size values must be positive.";
    if (s.some((v) => v > 200)) return "Box size values are too large (max 200 Å per side).";

    const ex = Number(exhaustiveness);
    if (!Number.isInteger(ex) || ex < 1 || ex > 64) return "Exhaustiveness must be an integer between 1 and 64.";
    const nm = Number(numModes);
    if (!Number.isInteger(nm) || nm < 1 || nm > 20) return "Number of modes must be an integer between 1 and 20.";
    const sd = Number(seed);
    if (!Number.isInteger(sd) || sd < 0 || sd > 2_147_483_647) return "Seed must be a non-negative integer.";
    const phNum = Number(ph);
    if (!Number.isFinite(phNum) || phNum < 0 || phNum > 14) return "pH must be between 0 and 14.";

    return null;
  }, [receptorMode, receptorFile, pdbId, ligandMode, ligandFile, smiles, compoundName, boxCenter, boxSize, exhaustiveness, numModes, seed, ph]);

  const fetchStatus = useCallback(async (jobId: string, silent = false) => {
    if (!silent) setStatusLoading(true);
    try {
      const res = await getDockingStatus(jobId, token);
      setJob(res.job);
      return res.job;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to fetch job status.";
      if (!silent) toast.error(msg);
      return null;
    } finally {
      if (!silent) setStatusLoading(false);
    }
  }, [token]);

  const fetchResults = useCallback(async (jobId: string) => {
    setResultsLoading(true);
    setResultsError(null);
    try {
      const res = await getDockingResults(jobId, token);
      setResults(res);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to load results.";
      setResultsError(msg);
    } finally {
      setResultsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!initialJobId) return;
    void fetchStatus(initialJobId);
  }, [initialJobId, fetchStatus]);

  useEffect(() => {
    const jobId = job?.id;
    const status = job?.status;
    if (!jobId) return;
    if (status === "completed") {
      if (!results && !resultsLoading) void fetchResults(jobId);
      return;
    }
    if (status === "failed" || status === "cancelled") return;
    pollRef.current = setInterval(() => { void fetchStatus(jobId, true); }, 3000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [job?.id, job?.status, fetchStatus, fetchResults, results, resultsLoading]);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    const err = validate();
    if (err) {
      setSubmitError(err);
      toast.error(err);
      return;
    }
    setSubmitting(true);
    setResults(null);
    setResultsError(null);
    try {
      const fd = new FormData();
      if (receptorMode === "upload" && receptorFile) {
        fd.append("receptor_file", receptorFile);
      } else {
        fd.append("receptor", pdbId.trim().toUpperCase());
      }
      if (ligandMode === "upload" && ligandFile) {
        fd.append("ligand_file", ligandFile);
      } else if (ligandMode === "smiles") {
        fd.append("smiles", smiles.trim());
      } else {
        fd.append("ligand", compoundName.trim());
      }
      if (boxCenter.trim()) fd.append("box_center", boxCenter.trim());
      fd.append("box_size", boxSize.trim());
      fd.append("exhaustiveness", String(Number(exhaustiveness)));
      fd.append("num_modes", String(Number(numModes)));
      fd.append("seed", String(Number(seed)));
      fd.append("ph", String(Number(ph)));

      const res = await submitDocking(fd, token);
      setJob(res.job);
      toast.success(`Docking job submitted (${shortId(res.job.id, 12)}).`);
      await fetchStatus(res.job.id, true);
    } catch (e2) {
      const msg = e2 instanceof Error ? e2.message : "Job submission failed.";
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  const summary = getResultSummary(results);

  return (
    <AppShell title="Molecular Docking" subtitle="Submit a real docking job to the Phase 2 backend pipeline.">
      <div className="space-y-6">
        <BackendConfigNotice />
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm text-brand-700 dark:text-brand-100 font-medium">Workflow</p>
            <h2 className="mt-1 text-2xl font-semibold tracking-tight">New docking run</h2>
            <p className="mt-1 text-sm muted">Inputs are validated locally and executed by the existing MolDock pipeline. No simulated docking or fabricated scores.</p>
          </div>
          {job?.id && (
            <div className="panel px-4 py-3 text-sm">
              <div className="text-xs muted">Current job</div>
              <div className="font-mono mt-1">{shortId(job.id, 16)}</div>
            </div>
          )}
        </div>

        <form onSubmit={onSubmit} className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
          <div className="space-y-6">
            <section className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"><Upload size={18} /></div>
                <div>
                  <h3 className="font-semibold">1. Receptor</h3>
                  <p className="text-sm muted">Upload a PDB file or provide a PDB ID.</p>
                </div>
              </div>
              <div className="mt-4 flex gap-2">
                <button type="button" className={receptorMode === "upload" ? "btn-primary !py-2" : "btn-secondary !py-2"} onClick={() => setReceptorMode("upload")}>Upload PDB</button>
                <button type="button" className={receptorMode === "pdb_id" ? "btn-primary !py-2" : "btn-secondary !py-2"} onClick={() => setReceptorMode("pdb_id")}>PDB ID</button>
              </div>
              <div className="mt-4">
                {receptorMode === "upload" ? (
                  <label className="block">
                    <span className="label">Receptor PDB file</span>
                    <input className="input" type="file" accept=".pdb" onChange={(e) => setReceptorFile(e.target.files?.[0] || null)} />
                    <p className="mt-2 text-xs muted">Accepted: .pdb. Max {fmtBytes(MAX_UPLOAD_BYTES)} (backend limit applies).</p>
                  </label>
                ) : (
                  <label className="block">
                    <span className="label">PDB ID</span>
                    <input className="input font-mono uppercase" placeholder="e.g. 1CRN" value={pdbId} onChange={(e) => setPdbId(e.target.value)} maxLength={4} />
                    <p className="mt-2 text-xs muted">The backend will fetch the structure from RCSB when using a PDB ID.</p>
                  </label>
                )}
                <div className={`mt-3 text-sm ${receptorStatus.ok ? "text-emerald-700 dark:text-emerald-300" : "muted"}`}>{receptorStatus.text}</div>
                <UploadedReceptorIntegrityCheck file={receptorMode === "upload" ? receptorFile : null} pdbId={receptorMode === "pdb_id" ? pdbId : ""} token={token} />
              </div>
            </section>

            <section className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-300"><Beaker size={18} /></div>
                <div>
                  <h3 className="font-semibold">2. Ligand</h3>
                  <p className="text-sm muted">Upload SDF/MOL, or provide SMILES or a compound name.</p>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={ligandMode === "smiles" ? "btn-primary !py-2" : "btn-secondary !py-2"} onClick={() => setLigandMode("smiles")}>SMILES</button>
                <button type="button" className={ligandMode === "upload" ? "btn-primary !py-2" : "btn-secondary !py-2"} onClick={() => setLigandMode("upload")}>Upload SDF/MOL</button>
                <button type="button" className={ligandMode === "name" ? "btn-primary !py-2" : "btn-secondary !py-2"} onClick={() => setLigandMode("name")}>Compound name</button>
              </div>
              <div className="mt-4">
                {ligandMode === "upload" ? (
                  <label className="block">
                    <span className="label">Ligand file</span>
                    <input className="input" type="file" accept=".sdf,.mol" onChange={(e) => setLigandFile(e.target.files?.[0] || null)} />
                    <p className="mt-2 text-xs muted">Accepted: .sdf, .mol.</p>
                  </label>
                ) : ligandMode === "smiles" ? (
                  <label className="block">
                    <span className="label">SMILES</span>
                    <textarea className="input min-h-24 font-mono text-xs" placeholder="e.g. CC(=O)OC1=CC=CC=C1C(=O)O" value={smiles} onChange={(e) => setSmiles(e.target.value)} />
                  </label>
                ) : (
                  <label className="block">
                    <span className="label">Compound name</span>
                    <input className="input" placeholder="e.g. aspirin" value={compoundName} onChange={(e) => setCompoundName(e.target.value)} />
                    <p className="mt-2 text-xs muted">Enter a compound name, then retrieve its SMILES from PubChem.</p>
                    <button
                      type="button"
                      className="btn-secondary mt-3 !py-2"
                      disabled={!compoundName.trim() || resolvingLigand}
                      onClick={async () => {
                        if (!compoundName.trim() || resolvingLigand) return;
                        setResolvingLigand(true);
                        try {
                          const resolved = await resolveLigandName(compoundName, token);
                          setSmiles(resolved.smiles);
                          setLigandMode("smiles");
                          toast.success(`SMILES retrieved from PubChem for ${resolved.name}.`);
                        } catch (error) {
                          toast.error(error instanceof Error ? error.message : "PubChem lookup failed.");
                        } finally {
                          setResolvingLigand(false);
                        }
                      }}
                    >
                      {resolvingLigand ? "Looking up on PubChem..." : "Get SMILES from name (PubChem)"}
                    </button>
                  </label>
                )}
                <div className={`mt-3 text-sm ${ligandStatus.ok ? "text-emerald-700 dark:text-emerald-300" : "muted"}`}>{ligandStatus.text}</div>
              </div>
            </section>

            <section className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"><Box size={18} /></div>
                <div>
                  <h3 className="font-semibold">3. Docking configuration</h3>
                  <p className="text-sm muted">Defaults match the backend pipeline. Leave box center empty to use pipeline default behavior.</p>
                </div>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="block sm:col-span-2">
                  <span className="label">Box center (x,y,z) — optional</span>
                  <input className="input font-mono" placeholder="e.g. 10.5, -2.3, 18.0" value={boxCenter} onChange={(e) => setBoxCenter(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">Box size (x,y,z) Å</span>
                  <input className="input font-mono" value={boxSize} onChange={(e) => setBoxSize(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">Exhaustiveness (1–64)</span>
                  <input className="input" type="number" min={1} max={64} value={exhaustiveness} onChange={(e) => setExhaustiveness(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">Number of modes (1–20)</span>
                  <input className="input" type="number" min={1} max={20} value={numModes} onChange={(e) => setNumModes(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">Random seed</span>
                  <input className="input" type="number" min={0} value={seed} onChange={(e) => setSeed(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">pH</span>
                  <input className="input" type="number" min={0} max={14} step="0.1" value={ph} onChange={(e) => setPh(e.target.value)} />
                </label>
              </div>
            </section>

            {submitError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200 flex items-start gap-3">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <div>{submitError}</div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="btn-primary" disabled={submitting}>
                <Play size={16} /> {submitting ? "Submitting job..." : "Run docking"}
              </button>
              <p className="text-xs muted">Submission creates a real backend job. You can monitor status below.</p>
            </div>
          </div>

          <div className="space-y-6">
            <section className="panel p-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="font-semibold">Job status</h3>
                  <p className="text-sm muted">Automatic polling every 3 seconds while queued/running.</p>
                </div>
                <button type="button" className="btn-secondary !px-3" onClick={() => job?.id && void fetchStatus(job.id)} disabled={!job?.id || statusLoading}>
                  <RefreshCw size={16} className={statusLoading ? "animate-spin" : ""} />
                </button>
              </div>

              {!job ? (
                <div className="mt-6 rounded-xl border border-dashed p-8 text-center text-sm muted">
                  No job submitted yet. Configure inputs and run docking.
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <StatusBadge status={job.status} />
                    <span className="font-mono text-xs muted">{job.id}</span>
                  </div>
                  <div className="grid gap-3 text-sm sm:grid-cols-2">
                    <div className="rounded-lg border bg-slate-50/70 p-3 dark:bg-slate-900/40"><div className="text-xs muted">Created</div><div className="mt-1">{formatDate(job.created_at)}</div></div>
                    <div className="rounded-lg border bg-slate-50/70 p-3 dark:bg-slate-900/40"><div className="text-xs muted">Updated</div><div className="mt-1">{formatDate(job.updated_at)}</div></div>
                    <div className="rounded-lg border bg-slate-50/70 p-3 dark:bg-slate-900/40"><div className="text-xs muted">Started</div><div className="mt-1">{formatDate(job.started_at)}</div></div>
                    <div className="rounded-lg border bg-slate-50/70 p-3 dark:bg-slate-900/40"><div className="text-xs muted">Finished</div><div className="mt-1">{formatDate(job.finished_at)}</div></div>
                  </div>

                  {job.status === "queued" && <div className="text-sm muted">Job is queued. The backend worker will pick it up.</div>}
                  {job.status === "running" && <div className="text-sm text-blue-700 dark:text-blue-300">Job is running. This page will update automatically.</div>}
                  {job.status === "completed" && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 flex items-start gap-3">
                      <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
                      <div>
                        <div className="font-medium">Docking completed</div>
                        <div className="mt-1">Results were loaded from the backend. Open the full analysis page for details.</div>
                      </div>
                    </div>
                  )}
                  {job.status === "failed" && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                      <div className="font-medium">Job failed</div>
                      <div className="mt-1">{job.error || "The backend reported a failure without an error message."}</div>
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="panel p-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="font-semibold">Results summary</h3>
                  <p className="text-sm muted">Shown only when the backend returns completed results.</p>
                </div>
                {job?.status === "completed" && (
                  <Link className="btn-secondary !py-2" href={`/results?job=${encodeURIComponent(job.id)}`}>Open full results</Link>
                )}
              </div>

              {resultsLoading ? (
                <div className="mt-4 space-y-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-24 w-full" /></div>
              ) : resultsError ? (
                <div className="mt-4 text-sm text-red-700 dark:text-red-300">{resultsError}</div>
              ) : !results ? (
                <div className="mt-4 text-sm muted">No results loaded yet.</div>
              ) : (
                <div className="mt-4 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border p-4">
                      <div className="text-xs muted">Best binding affinity</div>
                      <div className="mt-2 text-xl font-semibold">
                        {typeof summary.best?.affinity_kcal_mol === "number" ? `${summary.best.affinity_kcal_mol.toFixed(3)} kcal/mol` : "Not available"}
                      </div>
                    </div>
                    <div className="rounded-lg border p-4">
                      <div className="text-xs muted">Poses returned</div>
                      <div className="mt-2 text-xl font-semibold">{summary.poses.length || (typeof summary.docking?.num_modes === "number" ? summary.docking.num_modes : "Not available")}</div>
                    </div>
                  </div>

                  <div>
                    <div className="text-sm font-medium mb-2">Ranked poses</div>
                    {summary.poses.length === 0 ? <div className="text-sm muted">No pose table returned.</div> : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead><tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2 pr-3">Pose</th><th className="py-2 pr-3">Affinity</th><th className="py-2 pr-3">RMSD lb</th><th className="py-2">RMSD ub</th></tr></thead>
                          <tbody>
                            {summary.poses.slice(0, 5).map((p, i) => (
                              <tr key={i} className="border-b last:border-0">
                                <td className="py-2 pr-3">{String(p.index ?? i + 1)}</td>
                                <td className="py-2 pr-3">{typeof p.affinity_kcal_mol === "number" ? p.affinity_kcal_mol.toFixed(3) : "—"}</td>
                                <td className="py-2 pr-3">{typeof p.rmsd_lb === "number" ? p.rmsd_lb.toFixed(3) : "—"}</td>
                                <td className="py-2">{typeof p.rmsd_ub === "number" ? p.rmsd_ub.toFixed(3) : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="text-sm font-medium mb-2">Interaction summary</div>
                    {summary.interactions.length === 0 ? (
                      <div className="text-sm muted">No interaction records returned by backend.</div>
                    ) : (
                      <div className="text-sm muted">{summary.interactions.length} interaction record(s) returned. Open full results for details.</div>
                    )}
                  </div>

                  <div>
                    <div className="text-sm font-medium mb-2">Downloads</div>
                    <div className="flex flex-wrap gap-2">
                      {Object.keys(results.downloads || {}).length === 0 ? (
                        <span className="text-sm muted">No downloadable files reported.</span>
                      ) : (
                        Object.entries(results.downloads).map(([name, path]) => (
                          <button key={name} type="button" className="btn-secondary !py-2 !px-3 text-xs" onClick={async () => {
                            try { await downloadJobFile(path, name, token); }
                            catch (e) { toast.error(e instanceof Error ? e.message : "Download failed."); }
                          }}>
                            <Download size={14} /> {name}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        </form>
      </div>
    </AppShell>
  );
}
