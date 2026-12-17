"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/components/auth-provider";

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading, configured } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (loading) return;
    if (!configured) return;
    if (!user) {
      const next = encodeURIComponent(pathname || "/dashboard");
      router.replace(`/login?next=${next}`);
    }
  }, [loading, configured, user, router, pathname]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6">
        <div className="panel p-6 text-sm muted">Checking session...</div>
      </div>
    );
  }

  if (configured && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6">
        <div className="panel p-6 text-sm muted">Redirecting to sign in...</div>
      </div>
    );
  }

  if (!configured) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          Supabase is not configured for this frontend. Authentication and protected API calls are disabled until
          <code className="mx-1">NEXT_PUBLIC_SUPABASE_URL</code> and <code className="mx-1">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>
          are set in a new MolDock Supabase project.
        </div>
        {children}
      </div>
    );
  }

  return <>{children}</>;
}
