"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { Dna, Search, Copy, Download, ChevronDown, ChevronUp, AlertCircle, Beaker, AlignLeft } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { BackendConfigNotice } from "@/components/backend-config-notice";
import { useAuth } from "@/components/auth-provider";
import { runBlast, runMsa } from "@/lib/api";

type Tool = "blastp" | "blastn" | "msa";
type BlastHit = {
  rank?: number;
  subject_id?: string;
  description?: string;
  organism?: string;
  accession?: string;
  ref_url?: string;
  raw_score?: number;
  bit_score?: number;
  e_value?: string | number;
  identity_pct?: number;
  coverage?: number;
  query_start?: number;
  query_end?: number;
  subject_start?: number;
  subject_end?: number;
  query_aln?: string;
  subject_aln?: string;
  match_mid?: string;
};

type BlastResponse = {
  mode?: string;
  program?: string;
  database?: string;
  database_size?: number;
  query_length?: number;
  hits?: BlastHit[];
  note?: string;
};

type MsaResponse = {
  mode?: string;
  count?: number;
  alignment?: {
    columns?: number;
    method?: string;
    guide_tree?: string;
    conservation?: number[];
    sequences?: Array<{ id?: string; aligned?: string }>;
  };
};

const TABS: Array<{ key: Tool; label: string; icon: typeof Dna; desc: string }> = [
  { key: "blastp", label: "Protein BLAST", icon: Beaker, desc: "Search a protein query against a local/demo or custom protein FASTA database." },
  { key: "blastn", label: "Nucleotide BLAST", icon: Dna, desc: "Search a nucleotide query against a local/demo or custom nucleotide FASTA database." },
  { key: "msa", label: "Multiple Sequence Alignment", icon: AlignLeft, desc: "Align multiple sequences with the local progressive MSA engine." },
];

const AA_RE = /^[ACDEFGHIKLMNPQRSTVWYXBZJUO*\-\s]+$/i;
const NT_RE = /^[ACGTURYKMSWBDHVN\-\s]+$/i;

function parseFastaPreview(text: string): { entries: Array<{ id: string; seq: string }>; error: string | null } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const entries: Array<{ id: string; seq: string }> = [];
  let currentId: string | null = null;
  let seqParts: string[] = [];
  const hasHeader = lines.some((l) => l.trim().startsWith(">"));
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      if (currentId !== null) entries.push({ id: currentId, seq: seqParts.join("").replace(/\s+/g, "").toUpperCase() });
      currentId = line.slice(1).trim() || `seq_${entries.length + 1}`;
      seqParts = [];
    } else {
      if (!hasHeader && currentId === null) currentId = "query";
      seqParts.push(line);
    }
  }
  if (currentId !== null || seqParts.length > 0) {
    entries.push({ id: currentId || "query", seq: seqParts.join("").replace(/\s+/g, "").toUpperCase() });
  }
  if (entries.length === 0) return { entries: [], error: "No sequence found." };
  if (entries.some((e) => !e.seq)) return { entries, error: "A FASTA entry is missing sequence data." };
  return { entries, error: null };
}

function validateSeq(seq: string, kind: "protein" | "nucleotide"): string | null {
  const clean = seq.replace(/\s+/g, "");
  if (!clean) return "Sequence is empty.";
  if (clean.length < 4) return "Sequence is too short (minimum 4 characters).";
  if (kind === "protein") {
    if (!AA_RE.test(clean)) return "Protein sequence contains invalid characters. Allowed: standard amino acid letters, X/B/Z/J/U/O/*/- and whitespace.";
  } else {
    if (!NT_RE.test(clean)) return "Nucleotide sequence contains invalid characters. Allowed: A C G T U R Y K M S W B D H V N and -.";
  }
  return null;
}

function downloadText(filename: string, content: string, type = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

function fmtNum(v: unknown, digits = 2) {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function organismFromDescription(description?: string): string {
  if (!description) return "Not available";
  // UniProt/Swiss-Prot titles use OS=... followed by taxonomy metadata.
  const osMatch = description.match(/\\bOS=(.+?)(?=\\s+(?:OX|GN|PE|SV)=|$)/);
  if (osMatch?.[1]?.trim()) return osMatch[1].trim().replace(/\\s+/g, " ");
  // NCBI titles often append the organism in square brackets.
  const bracketMatch = description.match(/\\[([^\\]]+)\\]\\s*$/);
  return bracketMatch?.[1]?.trim() || "Not available";
}
export function SequenceLabClient() {
  const params = useSearchParams();
  const router = useRouter();
  const { session } = useAuth();
  const token = session?.access_token || null;
  const tool = (params.get("tool") as Tool) || "blastp";
  const active: Tool = tool === "blastn" || tool === "msa" ? tool : "blastp";

  const [queryText, setQueryText] = useState("");
  const [queryFile, setQueryFile] = useState<File | null>(null);
  const [dbFile, setDbFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blastResult, setBlastResult] = useState<BlastResponse | null>(null);
  const [msaResult, setMsaResult] = useState<MsaResponse | null>(null);
  const [filter, setFilter] = useState("");
  const [sortKey, setSortKey] = useState<"rank" | "identity" | "coverage" | "bitscore" | "evalue">("rank");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  useEffect(() => { setError(null); setBlastResult(null); setMsaResult(null); setExpanded({}); setFilter(""); }, [active]);

  const preview = useMemo(() => {
    if (!queryText.trim()) return null;
    const parsed = parseFastaPreview(queryText);
    if (parsed.error) return { error: parsed.error, entries: parsed.entries };
    return { error: null, entries: parsed.entries };
  }, [queryText]);

  function setTab(next: Tool) { router.push(`/sequence-lab?tool=${next}`); }

  async function onBlastSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setBlastResult(null); setExpanded({});
    if (!queryFile && !queryText.trim()) { setError("Provide a query sequence (paste FASTA/sequence or upload a FASTA file)."); return; }
    if (queryText.trim()) {
      const parsed = parseFastaPreview(queryText);
      if (parsed.error) { setError(parsed.error); return; }
      const kind = active === "blastn" ? "nucleotide" : "protein";
      const v = validateSeq(parsed.entries[0]?.seq || "", kind);
      if (v) { setError(v); return; }
    }
    setSubmitting(true);
    try {
      const fd = new FormData();
      if (queryFile) fd.append("query_file", queryFile);
      else fd.append("query", queryText);
      if (dbFile) fd.append("database_file", dbFile);
      fd.append("db_type", active === "blastn" ? "nucleotide" : "protein");
      const res = await runBlast(fd, token) as BlastResponse;
      setBlastResult(res);
      toast.success("BLAST search completed.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "BLAST request failed.";
      setError(msg); toast.error(msg);
    } finally { setSubmitting(false); }
  }

  async function onMsaSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setMsaResult(null);
    const source = queryFile ? await queryFile.text() : queryText;
    if (!source.trim()) { setError("Provide at least two sequences in FASTA format."); return; }
    const parsed = parseFastaPreview(source);
    if (parsed.error) { setError(parsed.error); return; }
    if (parsed.entries.length < 2) { setError("MSA requires at least two sequences."); return; }
    for (const entry of parsed.entries) {
      const kind = NT_RE.test(entry.seq) && !/[EFILPQZ]/i.test(entry.seq) ? "nucleotide" : "protein";
      const v = validateSeq(entry.seq, kind);
      if (v) { setError(`${entry.id}: ${v}`); return; }
    }
    setSubmitting(true);
    try {
      const fd = new FormData();
      if (queryFile) fd.append("sequence_file", queryFile);
      else fd.append("sequences", queryText);
      fd.append("max_sequences", "50");
      const res = await runMsa(fd, token) as MsaResponse;
      setMsaResult(res);
      toast.success("Alignment completed.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "MSA request failed.";
      setError(msg); toast.error(msg);
    } finally { setSubmitting(false); }
  }

  const hits = useMemo(() => {
    const raw = blastResult?.hits || [];
    const q = filter.trim().toLowerCase();
    let list = raw.map((h, i) => ({ ...h, _idx: i }));
    if (q) list = list.filter((h) => [h.accession, h.subject_id, h.description, h.e_value].some((v) => String(v || "").toLowerCase().includes(q)));
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      const av = sortKey === "rank" ? (a.rank ?? a._idx + 1) : sortKey === "identity" ? (a.identity_pct ?? -1) : sortKey === "coverage" ? (a.coverage ?? -1) : sortKey === "bitscore" ? (a.bit_score ?? -1) : Number(a.e_value ?? Number.POSITIVE_INFINITY);
      const bv = sortKey === "rank" ? (b.rank ?? b._idx + 1) : sortKey === "identity" ? (b.identity_pct ?? -1) : sortKey === "coverage" ? (b.coverage ?? -1) : sortKey === "bitscore" ? (b.bit_score ?? -1) : Number(b.e_value ?? Number.POSITIVE_INFINITY);
      return ((Number(av) || 0) - (Number(bv) || 0)) * dir;
    });
    return list;
  }, [blastResult, filter, sortKey, sortDir]);

  function toggleSort(key: typeof sortKey) {
    if (sortKey === key) setSortDir((d) => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir(key === "rank" ? "asc" : "desc"); }
  }

  async function copyText(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); toast.success(`${label} copied.`); } catch { toast.error("Copy failed."); }
  }

  const activeMeta = TABS.find((t) => t.key === active)!;

  return (
    <AppShell title="Sequence Laboratory" subtitle="Protein BLAST, Nucleotide BLAST, and Multiple Sequence Alignment using the Phase 2 backend.">
      <div className="space-y-6">
        <BackendConfigNotice />
        <div className="panel p-2 flex flex-wrap gap-2">
          {TABS.map((t) => {
            const Icon = t.icon;
            const selected = t.key === active;
            return (
              <button key={t.key} onClick={() => setTab(t.key)} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors ${selected ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"}`}>
                <Icon size={16} /> {t.label}
              </button>
            );
          })}
        </div>

        <div className="grid gap-6 xl:grid-cols-[1fr_1.1fr]">
          <div className="panel p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"><activeMeta.icon size={20} /></div>
              <div>
                <h2 className="text-lg font-semibold">{activeMeta.label}</h2>
                <p className="text-sm muted mt-1">{activeMeta.desc}</p>
              </div>
            </div>

            <form className="mt-6 space-y-4" onSubmit={active === "msa" ? onMsaSubmit : onBlastSubmit}>
              <div>
                <label className="label">{active === "msa" ? "Sequences (FASTA, 2+)" : "Query sequence (FASTA or raw sequence)"}</label>
                <textarea className="input min-h-[180px] font-mono text-xs" value={queryText} onChange={(e) => setQueryText(e.target.value)} placeholder={active === "msa" ? ">seq1\nMKT...\n>seq2\nMKA..." : active === "blastn" ? ">query\nATGCGT..." : ">query\nMKTAYIAK..."} />
                <p className="mt-1 text-xs muted">Paste sequence text or upload a FASTA file. Uploaded file is used when provided.</p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="label">{active === "msa" ? "FASTA file (optional)" : "Query FASTA file (optional)"}</span>
                  <input type="file" accept=".fasta,.fa,.faa,.fna,.txt" className="input" onChange={(e) => setQueryFile(e.target.files?.[0] || null)} />
                </label>
                {active !== "msa" && (
                  <label className="block">
                    <span className="label">Custom database FASTA (optional)</span>
                    <input type="file" accept=".fasta,.fa,.faa,.fna,.txt" className="input" onChange={(e) => setDbFile(e.target.files?.[0] || null)} />
                    <p className="mt-1 text-xs muted">If omitted, backend uses local BLAST+/demo database.</p>
                  </label>
                )}
              </div>

              {preview && (
                <div className="rounded-lg border bg-slate-50 p-3 text-xs dark:bg-slate-900/40">
                  <div className="font-medium mb-1">Query preview</div>
                  {preview.error ? <div className="text-red-600 dark:text-red-300">{preview.error}</div> : (
                    <div className="space-y-1 muted">
                      <div>Sequences detected: <span className="font-medium text-slate-700 dark:text-slate-200">{preview.entries.length}</span></div>
                      <div>First ID: <span className="font-medium text-slate-700 dark:text-slate-200">{preview.entries[0].id}</span></div>
                      <div>First length: <span className="font-medium text-slate-700 dark:text-slate-200">{preview.entries[0].seq.length}</span> residues/bases</div>
                    </div>
                  )}
                </div>
              )}

              {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200 flex gap-2"><AlertCircle size={16} className="mt-0.5 shrink-0" />{error}</div>}

              <div className="flex flex-wrap gap-3">
                <button type="submit" className="btn-primary" disabled={submitting}>{submitting ? "Processing..." : active === "msa" ? "Run alignment" : "Run BLAST"}</button>
                <button type="button" className="btn-secondary" onClick={() => { setQueryText(""); setQueryFile(null); setDbFile(null); setBlastResult(null); setMsaResult(null); setError(null); }}>Clear</button>
              </div>
              <p className="text-xs muted">Requests are sent to the Phase 2 backend with your Supabase Bearer token. No fake hits or alignments are generated.</p>
            </form>
          </div>

          <div className="panel p-6 min-w-0">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold">Results</h3>
                <p className="text-sm muted mt-1">{active === "msa" ? "Alignment output from backend." : "BLAST hits from backend."}</p>
              </div>
              {active !== "msa" && blastResult?.hits && (
                <button className="btn-secondary !py-2" onClick={() => downloadText(`blast-${active}-result.json`, JSON.stringify(blastResult, null, 2), "application/json")}><Download size={15} /> JSON</button>
              )}
              {active === "msa" && msaResult?.alignment && (
                <button className="btn-secondary !py-2" onClick={() => {
                  const seqs = msaResult.alignment?.sequences || [];
                  const fasta = seqs.map((s) => `>${s.id || "sequence"}\n${s.aligned || ""}`).join("\n");
                  downloadText("msa-alignment.fasta", fasta);
                }}><Download size={15} /> FASTA</button>
              )}
            </div>

            {active !== "msa" && (
              <>
                <div className="mt-4 flex flex-wrap gap-3 items-center">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input className="input !pl-9" placeholder="Filter by accession, description..." value={filter} onChange={(e) => setFilter(e.target.value)} />
                  </div>
                  <div className="text-xs muted">{blastResult ? `${hits.length} hit(s)` : "No search yet"}</div>
                </div>

                {blastResult && (
                  <div className="mt-3 text-xs muted space-y-1">
                    <div>Mode: <span className="font-medium text-slate-700 dark:text-slate-200">{blastResult.mode || "—"}</span>{blastResult.program ? ` • Program: ${blastResult.program}` : ""}{blastResult.database ? ` • DB: ${blastResult.database}` : ""}</div>
                    {typeof blastResult.query_length === "number" && <div>Query length: {blastResult.query_length}</div>}
                    {typeof blastResult.database_size === "number" && <div>Database sequences: {blastResult.database_size}</div>}
                    {blastResult.note && <div className="text-amber-700 dark:text-amber-300">{blastResult.note}</div>}
                  </div>
                )}

                <div className="mt-4 overflow-x-auto">
                  {!blastResult ? (
                    <div className="rounded-lg border border-dashed p-8 text-center text-sm muted">Run a BLAST search to see results.</div>
                  ) : hits.length === 0 ? (
                    <div className="rounded-lg border border-dashed p-8 text-center text-sm muted">No hits returned by the backend for this query.</div>
                  ) : (
                    <table className="w-full text-sm min-w-[860px]">
                      <thead><tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500">
                        {([["rank","Rank"],["identity","Identity %"],["coverage","Coverage"],["bitscore","Bit score"],["evalue","E-value"]] as const).map(([k,label]) => (
                          <th key={k} className="py-2 pr-3"><button className="hover:text-slate-800 dark:hover:text-slate-200" onClick={() => toggleSort(k)}>{label}</button></th>
                        ))}
                        <th className="py-2 pr-3">Accession</th><th className="py-2 pr-3">Description</th><th className="py-2 pr-3">Organism</th><th className="py-2">Alignment</th>
                      </tr></thead>
                      <tbody>
                        {hits.map((h, i) => {
                          const rowKey = i;
                          const isOpen = !!expanded[rowKey];
                          return (
                            <FragmentRow key={rowKey} hit={h} isOpen={isOpen} onToggle={() => setExpanded((p) => ({ ...p, [rowKey]: !p[rowKey] }))} onCopy={(v) => void copyText(v, "Accession")} />
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}

            {active === "msa" && (
              <div className="mt-4">
                {!msaResult ? (
                  <div className="rounded-lg border border-dashed p-8 text-center text-sm muted">Run MSA to see aligned sequences.</div>
                ) : !msaResult.alignment ? (
                  <div className="rounded-lg border border-dashed p-8 text-center text-sm muted">No alignment returned.</div>
                ) : (
                  <div className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-3 text-sm">
                      <div className="rounded-lg border p-3"><div className="text-xs muted">Sequences</div><div className="font-semibold mt-1">{msaResult.count ?? msaResult.alignment.sequences?.length ?? "—"}</div></div>
                      <div className="rounded-lg border p-3"><div className="text-xs muted">Alignment length</div><div className="font-semibold mt-1">{msaResult.alignment.columns ?? "—"}</div></div>
                      <div className="rounded-lg border p-3"><div className="text-xs muted">Mode</div><div className="font-semibold mt-1">{msaResult.mode || "local"}</div></div>
                    </div>
                    {msaResult.alignment.method && <div className="text-xs muted">Method: <span className="font-medium text-slate-700 dark:text-slate-200">{msaResult.alignment.method}</span></div>}

                    <div className="overflow-auto rounded-lg border bg-slate-950 text-slate-100 p-4">
                      <div className="min-w-[700px] font-mono text-xs space-y-1">
                        {(msaResult.alignment.sequences || []).map((s, idx) => (
                          <div key={idx} className="flex gap-3">
                            <div className="w-40 shrink-0 truncate text-slate-300" title={s.id || `seq_${idx + 1}`}>{s.id || `seq_${idx + 1}`}</div>
                            <div className="whitespace-pre tracking-wide">
                              {(s.aligned || "").split("").map((ch, i) => (
                                <span key={i} className={ch === "-" ? "text-slate-500" : (msaResult.alignment?.conservation?.[i] ?? 0) >= 100 ? "text-emerald-300" : (msaResult.alignment?.conservation?.[i] ?? 0) >= 70 ? "text-cyan-200" : "text-slate-100"}>{ch}</span>
                              ))}
                            </div>
                          </div>
                        ))}
                        {Array.isArray(msaResult.alignment.conservation) && msaResult.alignment.conservation.length > 0 && (
                          <div className="flex gap-3 pt-2 border-t border-slate-800 mt-2">
                            <div className="w-40 shrink-0 text-slate-400">Conservation</div>
                            <div className="whitespace-pre tracking-wide text-slate-400">
                              {msaResult.alignment.conservation.map((c, i) => <span key={i} title={`${c}%`}>{c >= 100 ? "*" : c >= 70 ? ":" : "."}</span>)}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                    <p className="text-xs muted">Colors indicate conserved positions (green = 100%, cyan = â‰¥70%). Gaps are shown as <span className="font-mono">-</span>.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="text-xs muted">
          <Link href="/dashboard" className="hover:underline">â† Back to dashboard</Link>
        </div>
      </div>
    </AppShell>
  );
}

function FragmentRow({ hit: h, isOpen, onToggle, onCopy }: { hit: BlastHit; isOpen: boolean; onToggle: () => void; onCopy: (v: string) => void }) {
  const acc = h.accession || h.subject_id || "—";
  return (
    <>
      <tr className="border-b last:border-0 align-top">
        <td className="py-2 pr-3">{h.rank ?? "—"}</td>
        <td className="py-2 pr-3">{fmtNum(h.identity_pct, 1)}{typeof h.identity_pct === "number" ? "%" : ""}</td>
        <td className="py-2 pr-3">{fmtNum(h.coverage, 1)}{typeof h.coverage === "number" ? "%" : ""}</td>
        <td className="py-2 pr-3">{fmtNum(h.bit_score, 1)}</td>
        <td className="py-2 pr-3 font-mono text-xs">{String(h.e_value ?? "—")}</td>
        <td className="py-2 pr-3">
          <div className="flex items-center gap-2">
            {h.ref_url ? <a className="text-brand-700 hover:underline dark:text-brand-100 font-mono text-xs" href={h.ref_url} target="_blank" rel="noreferrer">{acc}</a> : <span className="font-mono text-xs">{acc}</span>}
            {acc !== "—" && <button className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200" onClick={() => onCopy(String(acc))} aria-label="Copy accession"><Copy size={13} /></button>}
          </div>
        </td>
        <td className="py-2 pr-3 max-w-[260px]"><div className="truncate" title={h.description || ""}>{h.description || "—"}</div></td>
        <td className="py-2 pr-3 text-xs muted">{h.organism || organismFromDescription(h.description)}</td>
        <td className="py-2">
          <button className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-100" onClick={onToggle}>
            {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />} {isOpen ? "Hide" : "View"}
          </button>
        </td>
      </tr>
      {isOpen && (
        <tr className="border-b last:border-0">
          <td colSpan={9} className="py-3 pr-3">
            <div className="rounded-lg bg-slate-50 dark:bg-slate-900/40 border p-3">
              <div className="text-xs muted mb-2">Query {h.query_start ?? "?"}–{h.query_end ?? "?"} • Subject {h.subject_start ?? "?"}–{h.subject_end ?? "?"}</div>
              {h.query_aln || h.subject_aln || h.match_mid ? (
                <div className="overflow-x-auto font-mono text-xs leading-5">
                  <div className="whitespace-pre"><span className="text-slate-500">Query  </span>{h.query_aln || ""}</div>
                  <div className="whitespace-pre"><span className="text-slate-500">       </span>{h.match_mid || ""}</div>
                  <div className="whitespace-pre"><span className="text-slate-500">Sbjct  </span>{h.subject_aln || ""}</div>
                </div>
              ) : <div className="text-xs muted">No alignment text returned for this hit.</div>}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}



