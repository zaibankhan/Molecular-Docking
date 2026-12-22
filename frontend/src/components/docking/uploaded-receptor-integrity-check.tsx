"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, AlertTriangle, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";

type IntegrityResult = {
  chain_break_detected: boolean;
  gap_count: number;
  chains_analyzed: Array<{ chain: string; residue_count: number }>;
  gaps: Array<{ chain: string; from_residue: string; to_residue: string; missing_residue_numbers: number; ca_distance_angstrom: number; kind: string }>;
  uniprot_id: string | null;
  uniprot_mapping_status: string;
  message: string;
  method: string;
};

export function UploadedReceptorIntegrityCheck({ file, pdbId, token }: { file: File | null; pdbId: string; token: string | null }) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<IntegrityResult | null>(null);

  async function checkIntegrity() {
    const normalizedPdbId = pdbId.trim().toUpperCase();
    if (!file && !/^[A-Z0-9]{4}$/.test(normalizedPdbId)) {
      toast.error("Upload a PDB file or enter a valid 4-character PDB ID.");
      return;
    }
    if (file && (!file.name.toLowerCase().endsWith(".pdb") || file.size === 0 || file.size > 100 * 1024 * 1024)) {
      toast.error("Select a non-empty .pdb file under 100 MB.");
      return;
    }
    setLoading(true);
    setResult(null);
    try {
      const body = new FormData();
      if (file) body.append("receptor_file", file);
      else body.append("pdb_id", normalizedPdbId);
      const data = await apiFetch<IntegrityResult>("/api/receptor/check-chain-integrity", { method: "POST", body }, token);
      setResult(data);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Chain integrity analysis failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-slate-200/70 dark:border-slate-700 p-4 space-y-3">
      <button type="button" className="btn-secondary !py-2" onClick={checkIntegrity} disabled={(!file && !/^[A-Za-z0-9]{4}$/.test(pdbId.trim())) || loading}>
        {loading ? <><Loader2 size={16} className="inline mr-2 animate-spin" />Checking...</> : "Check Receptor Chain Integrity"}
      </button>
      {!file && !pdbId.trim() && <p className="text-xs muted">Upload a PDB file or enter a PDB ID to enable chain integrity analysis.</p>}
      {pdbId.trim() && !file && <p className="text-xs muted">The structure will be retrieved from RCSB PDB for analysis.</p>}
      {result && (
        <div className={`rounded-lg p-4 ${result.chain_break_detected ? "border border-amber-400/50 bg-amber-50/70 dark:bg-amber-950/20" : "border border-emerald-400/50 bg-emerald-50/70 dark:bg-emerald-950/20"}`}>
          <div className="flex items-center gap-2 font-semibold">
            {result.chain_break_detected ? <AlertTriangle size={18} className="text-amber-600" /> : <CheckCircle2 size={18} className="text-emerald-600" />}
            {result.message}
          </div>
          <p className="mt-2 text-sm muted">{result.gap_count} gap(s) detected across {result.chains_analyzed.length} chain(s).</p>
          {result.gaps.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm">
              {result.gaps.map((gap, index) => <li key={index}>Chain {gap.chain}: {gap.from_residue} → {gap.to_residue} ({gap.kind.replaceAll("_", " ")}; Cα distance {gap.ca_distance_angstrom} Å)</li>)}
            </ul>
          )}
          <div className="mt-3 text-sm">
            {result.uniprot_id ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>UniProt ID: <strong className="font-mono">{result.uniprot_id}</strong></span>
                <button type="button" className="btn-secondary !py-1.5" onClick={() => { void navigator.clipboard.writeText(result.uniprot_id!); toast.success("UniProt ID copied."); }}><Copy size={14} className="inline mr-1" />Copy UniProt ID</button>
              </div>
            ) : <p className="muted">UniProt ID could not be reliably identified from the uploaded PDB header.</p>}
          </div>
          {result.chain_break_detected && result.uniprot_id && (
            <div className="mt-4">
              <Link className="btn-primary !py-2" href={`/swiss-model?uniprot=${encodeURIComponent(result.uniprot_id)}`}>
                Search this UniProt ID in SWISS-MODEL Repository
              </Link>
            </div>
          )}
          <p className="mt-3 text-xs muted">{result.method}</p>
        </div>
      )}
    </div>
  );
}
