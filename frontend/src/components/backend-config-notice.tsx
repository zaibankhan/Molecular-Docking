"use client";

import { useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import { getApiConfigurationMessage, getHealth } from "@/lib/api";

export function BackendConfigNotice() {
  const message = getApiConfigurationMessage();
  const [state, setState] = useState<"checking" | "available" | "unavailable" | "unsafe">("checking");

  useEffect(() => {
    if (message) return;
    let active = true;
    getHealth().then((health) => {
      if (!active) return;
      setState(health.supabase_configured ? "available" : "unsafe");
    }).catch(() => {
      if (active) setState("unavailable");
    });
    return () => {
      active = false;
    };
  }, [message]);

  const statusMessage = message
    || (state === "unavailable" && "The backend API is unreachable. Check its deployment, URL, and CORS allow-list.")
    || (state === "unsafe" && "The backend is reachable but its Supabase service credentials are missing; authenticated services are not ready.")
    || null;
  if (!statusMessage) return null;

  return (
    <div
      role="status"
      className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <AlertCircle size={16} className="mr-2 inline" />
      Docking, BLAST, and MSA may be unavailable. {statusMessage}
    </div>
  );
}
