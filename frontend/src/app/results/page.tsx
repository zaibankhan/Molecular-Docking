"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { Download, RefreshCw, AlertCircle, FlaskConical, FileJson, FileText, Box } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth } from "@/components/auth/require-auth";
import { StatusBadge } from "@/components/ui/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/components/auth-provider";
import { downloadJobFile, fetchApiText, getDockingResults, type DockingResultsResponse } from "@/lib/api";
import { formatDate } from "@/lib/utils";

const NglViewer = dynamic(() => import("@/components/results/NglViewer"), {
  ssr: false,
  loading: () => <div className="min-h-[420px] flex items-center justify-center text-sm text-slate-300">Loading 3D viewer...</div>,
});

type Tab = "overview" | "poses" | "interactions" | "admet" | "downloads";
const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asStr = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

function splitPdbqtModels(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const models: string[] = [];
  let cur: string[] = [];
  let inModel = false;
  for (const line of lines) {
    if (line.startsWith("MODEL")) { inModel = true; cur = [line]; continue; }
    if (line.startsWith("ENDMDL")) { cur.push(line); models.push(cur.join("\n")); inModel = false; cur = []; continue; }
    if (inModel) cur.push(line);
  }
  if (models.length === 0 && text.trim()) return [text];
  return models;
}
function modelToPdbBlock(model: string, idx: number): string {
  const body = model.split(/\r?\n/).filter((l) => l.startsWith("ATOM") || l.startsWith("HETATM") || l.startsWith("TER"));
  return [`HEADER    DOCKED POSE ${idx}`, ...body, "END"].join("\n");
}
async function fetchTextFile(path: string, token: string | null): Promise<string> {
  return fetchApiText(path, token);
}

function ResultsInner() {
  const params = useSearchParams();
  const jobId = params.get("job") || "";
  const { session } = useAuth();
  const token = session?.access_token || null;
  const [data, setData] = useState<DockingResultsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [receptorText, setReceptorText] = useState<string | null>(null);
  const [receptorFormat, setReceptorFormat] = useState("pdb");
  const [poseModels, setPoseModels] = useState<string[]>([]);
  const [selectedPose, setSelectedPose] = useState(1);
  const [structureLoading, setStructureLoading] = useState(false);
  const [structureError, setStructureError] = useState<string | null>(null);
  const [repr, setRepr] = useState<"cartoon" | "ball+stick" | "stick" | "surface">("cartoon");
  const [ligRepr, setLigRepr] = useState<"ball+stick" | "stick" | "spacefill">("ball+stick");
  const [bg, setBg] = useState("#0f172a");
  const [showSurface, setShowSurface] = useState(false);

  const load = useCallback(async () => {
    if (!jobId) return;
    setLoading(true); setError(null);
    try { setData(await getDockingResults(jobId, token)); }
    catch (e) { setError(e instanceof Error ? e.message : "Failed to load results."); }
    finally { setLoading(false); }
  }, [jobId, token]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    async function loadStructures() {
      if (!data) return;
      setStructureLoading(true); setStructureError(null);
      try {
        const downloads = data.downloads || {};
        const receptorPath = downloads["receptor.pdb"] || downloads["receptor.pdbqt"] || null;
        const posesPath = downloads["poses.pdbqt"] || null;
        if (receptorPath) {
          const txt = await fetchTextFile(receptorPath, token);
          if (!cancelled) { setReceptorText(txt); setReceptorFormat(receptorPath.endsWith(".pdbqt") ? "pdbqt" : "pdb"); }
        } else if (!cancelled) { setReceptorText(null); }
        if (posesPath) {
          const txt = await fetchTextFile(posesPath, token);
          if (!cancelled) { const models = splitPdbqtModels(txt); setPoseModels(models); setSelectedPose(1); }
        } else if (!cancelled) { setPoseModels([]); }
      } catch (e) { if (!cancelled) setStructureError(e instanceof Error ? e.message : "Failed to load structure files."); }
      finally { if (!cancelled) setStructureLoading(false); }
    }
    void loadStructures();
    return () => { cancelled = true; };
  }, [data, token]);

  const result = (data?.results || {}) as Record<string, unknown>;
  const docking = (result.docking as Record<string, unknown> | undefined);
  const best = (docking?.best_pose as Record<string, unknown> | undefined);
  const poses: Array<Record<string, unknown>> = Array.isArray(docking?.poses)
    ? (docking.poses as Array<Record<string, unknown>>).map((pose: Record<string, unknown>) => ({
        ...pose,
        rmsd_lb: pose.rmsd_lower_bound ?? pose.rmsd_lb,
        rmsd_ub: pose.rmsd_upper_bound ?? pose.rmsd_ub,
      }))
    : [];
  const interactions = Array.isArray(result.interactions) ? (result.interactions as Array<Record<string, unknown>>) : [];
  const interactionContacts = interactions.map((it) => ({
    type: asStr(it.type) ?? undefined,
    receptor_coord: Array.isArray(it.receptor_coord) ? it.receptor_coord as number[] : null,
    ligand_coord: Array.isArray(it.ligand_coord) ? it.ligand_coord as number[] : null,
  }));
  const ligand = (result.ligand as Record<string, unknown> | undefined);
  const receptor = (result.receptor as Record<string, unknown> | undefined);
  const admet = (ligand?.admet as Record<string, unknown> | undefined);
  const box = (result.box as Record<string, unknown> | undefined);
  const config = (result.config as Record<string, unknown> | undefined);
  const selectedPoseData = poses.find((p) => asNum(p.index) === selectedPose) || poses[selectedPose - 1] || null;
  const selectedLigandText = useMemo(() => {
    if (poseModels.length === 0) return null;
    const idx = Math.max(1, Math.min(selectedPose, poseModels.length));
    return modelToPdbBlock(poseModels[idx - 1], idx);
  }, [poseModels, selectedPose]);
  const downloads = Object.entries(data?.downloads || {});

  return (
    <AppShell title="Results Analysis" subtitle="Real docking outputs, structures, and reports." actions={<button className="btn-secondary !px-3" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={16} className={loading ? "animate-spin" : ""} /></button>}>
      {!jobId ? (
        <div className="panel p-8 max-w-2xl"><div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"><FlaskConical size={22} /></div><h2 className="mt-4 text-lg font-semibold">Select a completed job</h2><p className="mt-2 text-sm muted">Open results from dashboard, docking workspace, or history. No placeholder scientific data is shown.</p><div className="mt-5"><Link href="/history" className="btn-primary">Open history</Link></div></div>
      ) : loading && !data ? (<div className="space-y-4"><Skeleton className="h-28 w-full" /><Skeleton className="h-[520px] w-full" /></div>
      ) : error && !data ? (<div className="panel p-6 max-w-2xl"><div className="text-sm text-red-700 dark:text-red-300 flex gap-2"><AlertCircle size={18} />{error}</div><div className="mt-4 flex gap-3"><Link href={`/docking?job=${encodeURIComponent(jobId)}`} className="btn-secondary">View job status</Link><Link href="/history" className="btn-primary">History</Link></div></div>
      ) : data ? (
        <div className="space-y-6">
          <div className="panel p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="text-xs muted">Job ID</div><div className="font-mono text-sm mt-1 break-all">{data.job.id}</div><div className="mt-2 flex items-center gap-3"><StatusBadge status={data.job.status} /><span className="text-xs muted">Real backend result</span></div></div><div className="text-sm muted grid gap-1 sm:text-right"><div>Created: {formatDate(data.job.created_at)}</div><div>Started: {formatDate(data.job.started_at)}</div><div>Finished: {formatDate(data.job.finished_at)}</div></div></div></div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <div className="panel p-5"><div className="text-xs muted">Best binding affinity</div><div className="mt-2 text-2xl font-semibold">{asNum(best?.affinity_kcal_mol) !== null ? `${asNum(best?.affinity_kcal_mol)!.toFixed(3)} kcal/mol` : "Not available"}</div></div>
            <div className="panel p-5"><div className="text-xs muted">Ranked poses</div><div className="mt-2 text-2xl font-semibold">{poses.length || (asNum(docking?.num_modes) ?? "Not available")}</div></div>
            <div className="panel p-5"><div className="text-xs muted">Receptor</div><div className="mt-2 text-sm font-medium break-all">{asStr(receptor?.source) || asStr(receptor?.name) || asStr(config?.receptor) || "Not available"}</div></div>
            <div className="panel p-5"><div className="text-xs muted">Ligand</div><div className="mt-2 text-sm font-medium break-all">{asStr(ligand?.canonical_smiles) || asStr(ligand?.name) || asStr(config?.ligand) || "Not available"}</div></div>
          </div>

          <div className="flex flex-wrap gap-2">{([["overview","Overview"],["poses","Poses"],["interactions","Interactions"],["admet","ADMET"],["downloads","Downloads"]] as [Tab,string][]).map(([k,label]) => (<button key={k} className={tab===k?"btn-primary !py-2":"btn-secondary !py-2"} onClick={() => setTab(k)}>{label}</button>))}</div>

          {tab === "overview" && (
            <div className="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
              <div className="panel p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4"><div><h3 className="font-semibold">3D molecular visualization</h3><p className="text-xs muted mt-1">Loaded from backend structure files. Select a pose to inspect.</p></div><div className="flex items-center gap-2"><label className="text-xs muted">Pose</label><select className="input !py-1.5 !w-auto" value={selectedPose} onChange={(e) => setSelectedPose(Number(e.target.value))} disabled={poseModels.length===0}>{poseModels.length===0 ? <option value={1}>Not available</option> : poseModels.map((_,i)=><option key={i} value={i+1}>Pose {i+1}</option>)}</select></div></div>
                {structureError && <div className="mb-3 text-sm text-red-700 dark:text-red-300">{structureError}</div>}
                <div className="grid gap-3 lg:grid-cols-[1fr_220px]">
                  <div className="min-h-[420px] rounded-lg border bg-slate-950 overflow-hidden">{structureLoading ? <div className="h-[420px] flex items-center justify-center text-sm text-slate-300">Loading structures...</div> : (!receptorText && !selectedLigandText) ? <div className="h-[420px] flex items-center justify-center text-sm text-slate-300 px-6 text-center">No structure files were available for 3D display.</div> : <NglViewer receptorPdb={receptorText} receptorFormat={receptorFormat} ligandPdb={selectedLigandText} ligandFormat="pdb" representation={repr} ligandRepresentation={ligRepr} background={bg} showSurface={showSurface} interactionContacts={selectedPose === 1 ? interactionContacts : []} />}</div>
                  <div className="space-y-3 text-sm">
                    <label className="block"><span className="label">Receptor style</span><select className="input" value={repr} onChange={(e)=>setRepr(e.target.value as typeof repr)}><option value="cartoon">Cartoon</option><option value="ball+stick">Ball + stick</option><option value="stick">Stick</option><option value="surface">Surface</option></select></label>
                    <label className="block"><span className="label">Ligand style</span><select className="input" value={ligRepr} onChange={(e)=>setLigRepr(e.target.value as typeof ligRepr)}><option value="ball+stick">Ball + stick</option><option value="stick">Stick</option><option value="spacefill">Spacefill</option></select></label>
                    <label className="block"><span className="label">Background</span><select className="input" value={bg} onChange={(e)=>setBg(e.target.value)}><option value="#0f172a">Dark slate</option><option value="#ffffff">White</option><option value="#111827">Graphite</option><option value="#e2e8f0">Light</option></select></label>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showSurface} onChange={(e)=>setShowSurface(e.target.checked)} /> Show receptor surface</label>
                    <div className="rounded-lg border p-3 text-xs muted"><div>Rotate: drag</div><div>Zoom: scroll/pinch</div><div>Pan: right-drag</div></div>
                  </div>
                </div>
              </div>
              <div className="space-y-6">
                <div className="panel p-5"><h3 className="font-semibold">Selected pose</h3>{selectedPoseData ? (<div className="mt-3 space-y-2 text-sm"><div className="flex justify-between gap-4"><span className="muted">Pose</span><span className="font-medium">{String(selectedPoseData.index ?? selectedPose)}</span></div><div className="flex justify-between gap-4"><span className="muted">Affinity</span><span className="font-medium">{asNum(selectedPoseData.affinity_kcal_mol) !== null ? `${asNum(selectedPoseData.affinity_kcal_mol)!.toFixed(3)} kcal/mol` : "Not available"}</span></div><div className="flex justify-between gap-4"><span className="muted">RMSD l.b.</span><span className="font-medium">{asNum(selectedPoseData.rmsd_lb) !== null ? asNum(selectedPoseData.rmsd_lb)!.toFixed(3) : "â€”"}</span></div><div className="flex justify-between gap-4"><span className="muted">RMSD u.b.</span><span className="font-medium">{asNum(selectedPoseData.rmsd_ub) !== null ? asNum(selectedPoseData.rmsd_ub)!.toFixed(3) : "â€”"}</span></div></div>) : <p className="mt-3 text-sm muted">No pose data available.</p>}</div>
                <div className="panel p-5"><h3 className="font-semibold">Docking configuration</h3><div className="mt-3 space-y-2 text-sm">
                  <div className="flex justify-between gap-4"><span className="muted">Exhaustiveness</span><span className="font-medium">{String(config?.exhaustiveness ?? "Not available")}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">Requested modes</span><span className="font-medium">{String(config?.num_modes ?? "Not available")}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">Seed</span><span className="font-medium">{String(config?.seed ?? "Not available")}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">Scoring</span><span className="font-medium">{String(config?.scoring ?? "Not available")}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">pH</span><span className="font-medium">{String(config?.ph ?? "Not available")}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">Box center</span><span className="font-medium font-mono text-xs">{Array.isArray(box?.center) ? (box!.center as unknown[]).join(", ") : "Not available"}</span></div>
                  <div className="flex justify-between gap-4"><span className="muted">Box size (Ã…)</span><span className="font-medium font-mono text-xs">{Array.isArray(box?.size) ? (box!.size as unknown[]).join(", ") : "Not available"}</span></div>
                </div></div>
              </div>
            </div>
          )}

          {tab === "poses" && (<div className="panel p-6"><h3 className="font-semibold">Ranked docking poses</h3><p className="mt-1 text-sm muted">Affinities and RMSD values are shown only when reported by the backend. RMSD is relative to the best pose (Vina convention).</p>{poses.length===0 ? <p className="mt-4 text-sm muted">No pose data available.</p> : (<div className="mt-4 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2 pr-4">Pose</th><th className="py-2 pr-4">Affinity (kcal/mol)</th><th className="py-2 pr-4">RMSD l.b.</th><th className="py-2 pr-4">RMSD u.b.</th><th className="py-2">Action</th></tr></thead><tbody>{poses.map((p,i)=>{const idx=asNum(p.index) ?? (i+1); return (<tr key={i} className={`border-b last:border-0 ${selectedPose===idx?"bg-brand-50/60 dark:bg-slate-800/50":""}`}><td className="py-2 pr-4 font-medium">{idx}</td><td className="py-2 pr-4">{asNum(p.affinity_kcal_mol)!==null?asNum(p.affinity_kcal_mol)!.toFixed(3):"â€”"}</td><td className="py-2 pr-4">{asNum(p.rmsd_lb)!==null?asNum(p.rmsd_lb)!.toFixed(3):"â€”"}</td><td className="py-2 pr-4">{asNum(p.rmsd_ub)!==null?asNum(p.rmsd_ub)!.toFixed(3):"â€”"}</td><td className="py-2"><button className="text-brand-700 hover:underline dark:text-brand-100" onClick={()=>{setSelectedPose(idx); setTab("overview");}}>View in 3D</button></td></tr>);})}</tbody></table></div>)}</div>)}

          {tab === "interactions" && (<div className="panel p-6"><h3 className="font-semibold">Molecular interactions</h3><p className="mt-1 text-sm muted">Only interactions reported by backend analysis are shown. Distances/residues are not invented.</p>{interactions.length===0 ? <p className="mt-4 text-sm muted">No interaction records were returned by the backend for this job.</p> : (<div className="mt-4 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2 pr-4">Type</th><th className="py-2 pr-4">Residue</th><th className="py-2 pr-4">Residue (full)</th><th className="py-2 pr-4">Distance (Ã…)</th><th className="py-2">Detail</th></tr></thead><tbody>{interactions.map((it,i)=>(<tr key={i} className="border-b last:border-0 align-top"><td className="py-2 pr-4 font-medium">{asStr(it.type) || asStr(it.kind) || "Interaction"}</td><td className="py-2 pr-4 font-mono text-xs">{asStr(it.residue) || (asStr(it.resname) && asNum(it.resnum)!==null ? `${it.resname}${it.resnum}` : "â€”")}</td><td className="py-2 pr-4">{asStr(it.residue_full) || "â€”"}</td><td className="py-2 pr-4">{asNum(it.distance_angstrom)!==null ? asNum(it.distance_angstrom)!.toFixed(2) : "â€”"}</td><td className="py-2 muted">{asStr(it.detail) || "â€”"}</td></tr>))}</tbody></table></div>)}<div className="mt-4 text-xs muted rounded-lg border p-3">{interactions.some((it) => Array.isArray(it.receptor_coord) && Array.isArray(it.ligand_coord)) ? "Atom-resolved backend contacts are available as 3D lines on the best-ranked pose (Pose 1)." : "No atom-resolved interaction coordinates are available for this job. Re-run docking after the backend update to generate contact overlays."}</div></div>)}

          {tab === "admet" && (<div className="grid gap-6 xl:grid-cols-2"><div className="panel p-6"><h3 className="font-semibold">ADMET-lite / drug-likeness</h3><p className="mt-1 text-sm muted">Values shown only when returned by backend. &quot;0&quot; is shown only for actual zero values.</p>{!admet ? <p className="mt-4 text-sm muted">No ADMET summary was returned by the backend.</p> : (<div className="mt-4 space-y-2 text-sm">{([
                    ["Molecular weight (Da)", admet.molecular_weight],
                    ["LogP", admet.logp],
                    ["H-bond donors", admet.hbd],
                    ["H-bond acceptors", admet.hba],
                    ["Rotatable bonds", admet.rotatable_bonds],
                    ["Lipinski violations", admet.lipinski_violations],
                    ["Lipinski pass", admet.lipinski_pass],
                  ] as Array<[string, unknown]>).map(([label, value]) => {
                    const text = value === null || value === undefined ? "Not available" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
                    return (<div key={label} className="flex justify-between gap-4 border-b last:border-0 py-2"><span className="muted">{label}</span><span className="font-medium">{text}</span></div>);
                  })}</div>)}</div><div className="panel p-6"><h3 className="font-semibold">Ligand summary</h3>{!ligand ? <p className="mt-4 text-sm muted">No ligand summary was returned.</p> : (<div className="mt-4 space-y-3 text-sm"><div><div className="text-xs muted">SMILES</div><div className="mt-1 font-mono text-xs break-all">{asStr(ligand.canonical_smiles) || "Not available"}</div></div><div><div className="text-xs muted">Input</div><div className="mt-1 break-all">{asStr(ligand.input) || "Not available"}</div></div><div><div className="text-xs muted">Properties source</div><div className="mt-1 text-xs muted">Only backend-provided fields are displayed.</div></div></div>)}</div></div>)}

          {tab === "downloads" && (<div className="panel p-6"><h3 className="font-semibold">Reports and structure files</h3><p className="mt-1 text-sm muted">Downloads use authenticated backend file endpoints. Only files reported by backend are listed.</p>{downloads.length===0 ? <p className="mt-4 text-sm muted">No downloadable files reported.</p> : (<div className="mt-4 grid gap-3 sm:grid-cols-2">{downloads.map(([name,path]) => { const Icon = name.endsWith(".json") ? FileJson : name.endsWith(".md") ? FileText : Box; return (<button key={name} className="flex items-center justify-between gap-3 rounded-lg border p-4 text-left hover:bg-slate-50 dark:hover:bg-slate-900/40" onClick={async()=>{try{await downloadJobFile(path,name,token); toast.success(`Downloaded ${name}`);}catch(e){toast.error(e instanceof Error?e.message:"Download failed.");}}}><div className="flex items-center gap-3 min-w-0"><Icon size={18} className="text-brand-700 dark:text-brand-100 shrink-0" /><div className="min-w-0"><div className="font-medium text-sm truncate">{name}</div><div className="text-xs muted truncate">Authenticated download</div></div></div><Download size={16} className="shrink-0 muted" /></button>); })}</div>)}<div className="mt-4 text-xs muted">Pose-specific PDB downloads are not exposed by the current backend file allowlist; full poses PDBQT is provided when available. PDF export is not generated client-side to avoid fabricating report fields.</div></div>)}
        </div>
      ) : null}
    </AppShell>
  );
}

export default function ResultsPage() {
  return (<RequireAuth><Suspense fallback={<main className="p-6"><Skeleton className="h-24 w-full" /></main>}><ResultsInner /></Suspense></RequireAuth>);
}


