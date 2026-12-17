import Link from "next/link";
import { ArrowRight, FlaskConical, Dna, Activity, ShieldCheck } from "lucide-react";

const features = [
  { icon: FlaskConical, title: "Molecular Docking", desc: "Submit receptor/ligand jobs through the backend pipeline with tracked status." },
  { icon: Dna, title: "Sequence Laboratory", desc: "BLAST and MSA workflows connected to the existing sequence tools." },
  { icon: Activity, title: "Results Analysis", desc: "Inspect affinities, poses, interactions, and downloadable reports." },
  { icon: ShieldCheck, title: "Supabase Auth", desc: "Session-based access pattern with protected dashboard routes." },
];

export default function HomePage() {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
  return (
    <main className="min-h-screen bg-[radial-gradient(ellipse_at_top,_rgba(47,143,203,0.10),_transparent_45%),linear-gradient(to_bottom,_rgb(var(--bg)),_rgb(var(--bg)))]">
      <div className="mx-auto max-w-7xl px-6 py-8">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white shadow-panel">
              <FlaskConical size={20} />
            </div>
            <div>
              <div className="text-lg font-semibold tracking-tight">MolDock</div>
              <div className="text-xs muted">Molecular Docking Platform</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Link className="btn-secondary" href="/login">Sign in</Link>
            <Link className="btn-primary" href="/dashboard">Open dashboard <ArrowRight size={16} /></Link>
          </div>
        </header>

        <section className="grid gap-10 py-16 lg:grid-cols-2 lg:items-end">
          <div>
            <div className="inline-flex items-center rounded-full border bg-white/70 px-3 py-1 text-xs font-medium text-brand-700 dark:bg-slate-900/60 dark:text-brand-100">
              MolDock research workspace
            </div>
            <h1 className="mt-5 max-w-3xl text-4xl font-semibold tracking-tight sm:text-5xl">
              Scientific docking workflows, built for real research teams.
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-7 muted">
              Prepare docking jobs, run protein and nucleotide sequence analyses, and review backend-returned results
              in one workspace. Real docking requires configured API and authentication services plus a compatible Vina worker.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link className="btn-primary" href="/dashboard">Go to dashboard</Link>
              {apiUrl
                ? <a className="btn-secondary" href={apiUrl} target="_blank" rel="noreferrer">API endpoint</a>
                : <span className="btn-secondary" aria-label="Backend API not configured">Backend API not configured</span>}
            </div>
          </div>
          <div className="panel p-6">
            <div className="flex items-center justify-between border-b pb-4">
              <div>
                <div className="text-sm font-medium">Workspace preview</div>
                <div className="text-xs muted">Application modules</div>
              </div>
              <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-200">Configure services to run</span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {["Docking jobs", "Results analysis", "Protein BLAST", "Sequence alignment"].map((label) => (
                <div key={label} className="rounded-lg border bg-slate-50/70 p-4 dark:bg-slate-900/40">
                  <div className="text-sm font-medium">{label}</div>
                  <div className="mt-2 text-xs muted">Available from the workspace navigation</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {features.map((f) => (
            <div key={f.title} className="panel p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100">
                <f.icon size={18} />
              </div>
              <h2 className="mt-4 text-base font-semibold">{f.title}</h2>
              <p className="mt-2 text-sm leading-6 muted">{f.desc}</p>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}
