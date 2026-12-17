import { Suspense } from "react";
import { RequireAuth } from "@/components/auth/require-auth";
import { DockingWorkspace } from "./docking-workspace";

export default function DockingPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<main className="p-6 text-sm muted">Loading docking workspace...</main>}>
        <DockingWorkspace />
      </Suspense>
    </RequireAuth>
  );
}
