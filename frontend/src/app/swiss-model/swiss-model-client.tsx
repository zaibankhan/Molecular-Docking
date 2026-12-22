"use client";

import { FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Download, ExternalLink, Loader2, Network, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { useAuth } from "@/components/auth-provider";
import {
  downloadSwissModelPdb,
  searchSwissModelRepository,
  type SwissModelRepositoryResponse,
  type SwissModelStructure,
} from "@/lib/api";

function display(value: number | string | null | undefined, suffix = "") {
  if (value === null || value === undefined || value === "") return "—";
  return `${value}${suffix}`;
}


function displayDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date);
}

function displayIdentity(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return `${numeric <= 1 ? (numeric * 100).toFixed(1) : numeric.toFixed(1)}%`;
}

function StructureCard({ item, token }: { item: SwissModelStructure; token: string | null }) {
  const [downloading, setDownloading] = useState(false);

  async function download() {
    setDownloading(true);
    try {
      await downloadSwissModelPdb(item.coordinates_url, token);
      toast.success("PDB structure downloaded. You can now upload it as the receptor on Molecular Docking.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "PDB download failed.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <article className="panel p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold uppercase text-brand-700 dark:bg-slate-800 dark:text-brand-100">
              {item.provider.replaceAll("_", " ")}
            </span>
            {item.template && <span className="font-mono text-sm">{item.template}</span>}
          </div>
          <p className="mt-2 text-sm muted">Target region: {display(item.from)} – {display(item.to)}</p>
        </div>
        <button type="button" className="btn-primary !py-2" onClick={() => void download()} disabled={downloading}>
          {downloading ? <Loader2 size={15} className="mr-2 inline animate-spin" /> : <Download size={15} className="mr-2 inline" />}
          Download PDB
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-lg border p-3"><dt className="muted text-xs font-semibold uppercase">Template</dt><dd className="mt-2 font-semibold">{display(item.template)}</dd></div>
        <div className="rounded-lg border p-3"><dt className="muted text-xs font-semibold uppercase">Sequence identity</dt><dd className="mt-2 font-semibold">{displayIdentity(item.sequence_identity)}</dd></div>
        <div className="rounded-lg border p-3"><dt className="muted text-xs font-semibold uppercase">Coverage</dt><dd className="mt-2 font-semibold">{displayIdentity(item.coverage)}</dd></div>
        <div className="rounded-lg border p-3"><dt className="muted text-xs font-semibold uppercase">QMEANDisCo</dt><dd className="mt-2 font-semibold">{display(item.qmean)}</dd></div>
        <div className="rounded-lg border p-3"><dt className="muted text-xs font-semibold uppercase">Residues</dt><dd className="mt-2 font-semibold">{display(item.from)}–{display(item.to)}</dd></div>
      </dl>
      <div className="text-xs muted">Created: {displayDate(item.created_date)}</div>
      {item.method && <p className="text-xs muted">Method: {item.method}{item.resolution ? ` · Resolution: ${item.resolution} Å` : ""}</p>}
    </article>
  );
}

export function SwissModelClient() {
  const searchParams = useSearchParams();
  const { session } = useAuth();
  const [accession, setAccession] = useState(searchParams.get("uniprot") || "");
  const [data, setData] = useState<SwissModelRepositoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const token = session?.access_token || null;

  useEffect(() => {
    const fromUrl = searchParams.get("uniprot");
    if (!fromUrl) return;
    const normalized = fromUrl.trim().toUpperCase();
    setAccession(normalized);
    if (!/^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9][A-Z][A-Z0-9]{2}[0-9]|[A-NR-Z][0-9][A-Z0-9]{8}[0-9])$/.test(normalized)) return;
    let active = true;
    setLoading(true);
    setError(null);
    searchSwissModelRepository(normalized, token)
      .then((result) => { if (active) setData(result); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Repository search failed."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [searchParams, token]);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = accession.trim().toUpperCase();
    if (!/^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9][A-Z][A-Z0-9]{2}[0-9]|[A-NR-Z][0-9][A-Z0-9]{8}[0-9])$/.test(normalized)) {
      setError("Enter a valid UniProt accession, for example P07900.");
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const result = await searchSwissModelRepository(normalized, token);
      setData(result);
      window.history.replaceState(null, "", `/swiss-model?uniprot=${encodeURIComponent(normalized)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Repository search failed.";
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell title="SWISS-MODEL Repository" subtitle="Find existing homology models and experimental structures by UniProt accession.">
      <div className="mx-auto max-w-5xl space-y-6">
        <section className="panel p-6">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-brand-50 p-3 text-brand-700 dark:bg-slate-800 dark:text-brand-100"><Network size={22} /></div>
            <div>
              <h2 className="text-xl font-semibold">Search available protein structures</h2>
              <p className="mt-1 text-sm muted">Enter the UniProt accession returned by Receptor Chain Integrity Check. MOLDOCK searches the existing SWISS-MODEL Repository; it does not generate a new model.</p>
            </div>
          </div>
          <form onSubmit={search} className="mt-5 flex flex-col gap-3 sm:flex-row">
            <label className="min-w-0 flex-1">
              <span className="label">UniProt accession</span>
              <input className="input font-mono uppercase" value={accession} onChange={(event) => setAccession(event.target.value.toUpperCase())} placeholder="e.g. P07900" autoComplete="off" />
            </label>
            <button className="btn-primary self-end !py-3" type="submit" disabled={loading}>
              {loading ? <Loader2 size={16} className="mr-2 inline animate-spin" /> : <Search size={16} className="mr-2 inline" />}
              Search Repository
            </button>
          </form>
          {error && <p role="alert" className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</p>}
        </section>

        <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/20 dark:text-sky-100">
          <div className="flex items-center gap-2 font-semibold"><ShieldCheck size={17} /> Structure selection workflow</div>
          <ol className="mt-2 list-inside list-decimal space-y-1">
            <li>Search using the UniProt accession from the chain-integrity result.</li>
            <li>Review the available structure metadata and select a suitable entry.</li>
            <li>Download its PDB coordinates.</li>
            <li>Open Molecular Docking and upload that PDB as the receptor. Do not rerun the chain-integrity check as part of this handoff.</li>
          </ol>
        </div>

        {data && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h3 className="text-lg font-semibold">Repository results for <span className="font-mono">{data.accession}</span></h3>
                <p className="text-sm muted">{data.message}</p>
              </div>
              <a className="btn-secondary !py-2" href={data.entry_url} target="_blank" rel="noreferrer">
                Open SWISS-MODEL entry <ExternalLink size={14} className="ml-2 inline" />
              </a>
            </div>
            {data.structures.length ? (
              <div className="grid gap-4">
                {data.structures.map((item, index) => <StructureCard key={item.id + index} item={item} token={token} />)}
              </div>
            ) : (
              <div className="panel p-6 text-sm muted">No downloadable PDB structure is currently listed for this accession. MOLDOCK will not create a replacement model automatically.</div>
            )}
          </section>
        )}
      </div>
    </AppShell>
  );
}
