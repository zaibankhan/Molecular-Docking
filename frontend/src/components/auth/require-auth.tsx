"use client";

import { useAuth } from "@/components/auth-provider";

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, configured } = useAuth();
  return (
    <div className="space-y-4">
      {configured && !user && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
        >
          You are viewing the public MolDock workspace. Protected backend actions and personal job
          records require an authenticated session; backend authorization remains enabled.
        </div>
      )}
      {!configured && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
        >
          The public workspace is available, but Supabase authentication is not configured. Protected
          backend actions and personal job records are unavailable.
        </div>
      )}
      {children}
    </div>
  );
}
