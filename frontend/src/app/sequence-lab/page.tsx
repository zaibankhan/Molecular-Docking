import { Suspense } from "react";
import { SequenceLabClient } from "./sequence-lab-client";
import { RequireAuth } from "@/components/auth/require-auth";

export default function SequenceLabPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<main className="p-6 text-sm muted">Loading...</main>}>
        <SequenceLabClient />
      </Suspense>
    </RequireAuth>
  );
}
