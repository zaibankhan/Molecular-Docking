import { Suspense } from "react";
import { RequireAuth } from "@/components/auth/require-auth";
import { SwissModelClient } from "./swiss-model-client";

export default function SwissModelPage() {
  return (
    <RequireAuth>
      <Suspense fallback={<main className="p-6 text-sm muted">Loading SWISS-MODEL Repository...</main>}>
        <SwissModelClient />
      </Suspense>
    </RequireAuth>
  );
}
