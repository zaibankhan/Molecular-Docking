"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Clock3, Mail, Pencil, ShieldCheck, User as UserIcon } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth } from "@/components/auth/require-auth";
import { useAuth } from "@/components/auth-provider";
import { formatDate } from "@/lib/utils";
import { getApiConfigurationMessage, getSupabaseConfigurationMessage } from "@/lib/api";

type Metadata = Record<string, unknown>;

function metadataValue(meta: Metadata | undefined, keys: string[]): string | null {
  if (!meta) return null;
  for (const key of keys) {
    const value = meta[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function initials(displayName: string | null, email: string | null) {
  const source = displayName || email?.split("@")[0] || "";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] || "";
  const second = parts.length > 1 ? parts[parts.length - 1]?.[0] || "" : "";
  return (first + second).toUpperCase();
}

function Field({ label, value, mono = false }: { label: string; value?: string | null; mono?: boolean }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-xs muted">{label}</div>
      <div className={`mt-1.5 text-sm break-words ${mono ? "font-mono text-xs" : "font-medium"}`}>
        {value || <span className="muted font-normal">Not available</span>}
      </div>
    </div>
  );
}

export default function ProfilePage() {
  const { user, session, configured, updateProfile } = useAuth();
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState("");
  const [saving, setSaving] = useState(false);

  const userMeta = (user?.user_metadata || {}) as Metadata;
  const appMeta = (user?.app_metadata || {}) as Metadata;
  const displayName = metadataValue(userMeta, ["full_name", "name"]) || metadataValue(appMeta, ["full_name", "name"]);
  const email = user?.email || null;
  const avatar = initials(displayName, email);
  const provider = metadataValue(appMeta, ["provider"]);
  const supabaseConfigMessage = getSupabaseConfigurationMessage();
  const apiConfigMessage = getApiConfigurationMessage();

  useEffect(() => {
    setFullName(displayName || "");
    setEditing(false);
  }, [displayName]);

  const accountStatus = useMemo(() => {
    if (!user) return "Not signed in";
    if (user.email_confirmed_at) return "Email confirmed";
    if (email) return "Email verification pending";
    return "Signed in";
  }, [user, email]);

  async function saveName() {
    if (!fullName.trim()) {
      toast.error("Full name cannot be empty.");
      return;
    }
    setSaving(true);
    try {
      const result = await updateProfile(fullName);
      if (!result.ok) {
        toast.error(result.error || "Could not update profile.");
        return;
      }
      setEditing(false);
      toast.success("Profile updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <RequireAuth>
      <AppShell title="Profile" subtitle="Your MolDock account identity and authentication status.">
        <div className="space-y-6">
          <div className="panel p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-xl font-semibold text-white shadow-panel">
                {avatar}
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-xl font-semibold">{displayName || "Researcher"}</h2>
                <p className="mt-1 text-sm muted break-all">{email || "No email available for this account."}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs muted">
                  <span className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1">
                    <ShieldCheck size={13} /> {accountStatus}
                  </span>
                  {provider && <span className="rounded-full border px-2.5 py-1">Provider: {provider}</span>}
                </div>
              </div>
              {configured && user && !editing && (
                <button className="btn-secondary" onClick={() => setEditing(true)}>
                  <Pencil size={15} /> Edit full name
                </button>
              )}
            </div>

            {configured && editing && (
              <div className="mt-6 border-t pt-6">
                <label className="label" htmlFor="full-name">Full name</label>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    id="full-name"
                    className="input"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your full name"
                    maxLength={120}
                  />
                  <div className="flex gap-3">
                    <button className="btn-primary" onClick={() => void saveName()} disabled={saving}>
                      {saving ? "Saving..." : "Save"}
                    </button>
                    <button className="btn-secondary" onClick={() => { setEditing(false); setFullName(displayName || ""); }} disabled={saving}>
                      Cancel
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-xs muted">Updated with Supabase Auth user metadata on your own account.</p>
              </div>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100">
                  <UserIcon size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Profile information</h3>
                  <p className="text-sm muted mt-0.5">Values supplied by Supabase Auth.</p>
                </div>
              </div>
              <div className="mt-5 grid gap-3">
                <Field label="Full name" value={displayName} />
                <Field label="Email address" value={email} />
                <Field label="Phone" value={user?.phone || null} />
                <Field label="User ID" value={user?.id || null} mono />
              </div>
            </div>

            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <ShieldCheck size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Account status</h3>
                  <p className="text-sm muted mt-0.5">Authentication and verification details.</p>
                </div>
              </div>
              <div className="mt-5 grid gap-3">
                <Field label="Account created" value={formatDate(user?.created_at)} />
                <Field label="Last sign-in" value={formatDate(user?.last_sign_in_at)} />
                <Field label="Email confirmation" value={user?.email_confirmed_at ? `Confirmed ${formatDate(user.email_confirmed_at)}` : "Not confirmed"} />
                <Field label="Current session" value={session ? "Active" : "No active session"} />
              </div>
            </div>
          </div>

          <div className="panel p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <Mail size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Account access</h3>
                  <p className="mt-1 text-sm muted">
                    Session expiry and authentication provider are shown here. Token values are never displayed.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 size={15} /> {accountStatus}
                </span>
                {session?.expires_at && (
                  <span className="inline-flex items-center gap-1.5 muted">
                    <Clock3 size={15} /> Expires {formatDate(new Date(session.expires_at * 1000).toISOString())}
                  </span>
                )}
              </div>
            </div>
            <div className="mt-5 border-t pt-5">
              <Link href="/settings" className="text-sm text-brand-700 hover:underline dark:text-brand-100">
                Manage security and session settings →
              </Link>
            </div>
          </div>

          {(supabaseConfigMessage || !configured) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {supabaseConfigMessage || "Supabase Auth is not configured. Profile editing is unavailable."}
              {" "}Profile editing requires Supabase Auth configuration.
            </div>
          )}
          {apiConfigMessage && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {apiConfigMessage} Docking and sequence-analysis services require the backend.
            </div>
          )}
        </div>
      </AppShell>
    </RequireAuth>
  );
}
