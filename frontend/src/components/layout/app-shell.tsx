"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  FlaskConical,
  LayoutDashboard,
  Dna,
  History,
  User,
  Microscope,
  Menu,
  BarChart3,
  Settings,
  LogOut,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useAuth } from "@/components/auth-provider";

const nav = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/docking", label: "Molecular Docking", icon: FlaskConical },
  { href: "/results", label: "Results Analysis", icon: BarChart3 },
  { href: "/sequence-lab", label: "Sequence Laboratory", icon: Dna },
  { href: "/history", label: "Docking History", icon: History },
  { href: "/profile", label: "Profile", icon: User },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({
  title,
  subtitle,
  children,
  actions,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { user, configured, signOut } = useAuth();

  async function handleSignOut() {
    try {
      await signOut();
      toast.success("Signed out.");
      router.push("/login");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sign out.");
    }
  }

  return (
    <div className="min-h-screen bg-[rgb(var(--bg))]">
      <div className="flex min-h-screen">
        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-40 w-72 border-r bg-white/95 backdrop-blur dark:bg-slate-950/95 lg:static lg:translate-x-0",
            open ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
          )}
        >
          <div className="flex h-16 items-center gap-3 border-b px-6">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-panel">
              <Microscope size={18} />
            </div>
            <div>
              <div className="font-semibold tracking-tight">MolDock</div>
              <div className="text-[11px] muted">Scientific Workspace</div>
            </div>
          </div>

          <nav className="p-4 space-y-1">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(item.href + "/");
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors",
                    active
                      ? "bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"
                      : "text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-900"
                  )}
                >
                  <Icon size={17} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="absolute bottom-0 left-0 right-0 border-t p-4 space-y-3">
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-900">
              <div className="text-xs font-medium">Session</div>
              <div className="mt-1 text-xs muted break-all">
                {configured ? (user ? user.email || user.id : "Not signed in") : "Supabase not configured"}
              </div>
            </div>
            {user && (
              <button onClick={() => void handleSignOut()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900">
                <LogOut size={16} /> Sign out
              </button>
            )}
          </div>
        </aside>

        {open && <button className="fixed inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu" />}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b bg-[rgb(var(--bg))]/90 px-4 backdrop-blur sm:px-6">
            <div className="flex items-center gap-3 min-w-0">
              <button className="btn-secondary !px-2.5 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
                <Menu size={18} />
              </button>
              <div className="min-w-0">
                <h1 className="text-lg font-semibold tracking-tight truncate">{title}</h1>
                {subtitle && <p className="text-xs muted hidden sm:block truncate">{subtitle}</p>}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {actions}
              <ThemeToggle />
              {user ? (
                <button className="btn-secondary hidden sm:inline-flex" onClick={() => void handleSignOut()}>Sign out</button>
              ) : (
                <Link className="btn-secondary" href="/login">Sign in</Link>
              )}
            </div>
          </header>
          <main className="flex-1 p-4 sm:p-6">{children}</main>
        </div>
      </div>
    </div>
  );
}
