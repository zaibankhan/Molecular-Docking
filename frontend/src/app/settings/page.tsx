"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  AlertCircle,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  Sun,
  UserCog,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth } from "@/components/auth/require-auth";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAuth } from "@/components/auth-provider";
import { formatDate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { getApiConfigurationMessage, getSupabaseConfigurationMessage } from "@/lib/api";

type ConfirmAction = "signout" | "others" | null;

const themes = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

function InfoRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b py-2.5 last:border-0">
      <span className="text-sm muted">{label}</span>
      <span className="text-sm font-medium text-right break-words">{value || <span className="muted font-normal">Not available</span>}</span>
    </div>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const { user, session, configured, signOut, changePassword } = useAuth();
  const supabaseConfigMessage = getSupabaseConfigurationMessage();
  const apiConfigMessage = getApiConfigurationMessage();
  const [mounted, setMounted] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setMounted(true), []);

  const metadata = (user?.user_metadata || {}) as Record<string, unknown>;
  const displayName = typeof metadata.full_name === "string" && metadata.full_name.trim()
    ? metadata.full_name.trim()
    : typeof metadata.name === "string" && metadata.name.trim()
      ? metadata.name.trim()
      : null;
  const appMeta = (user?.app_metadata || {}) as Record<string, unknown>;
  const provider = typeof appMeta.provider === "string" ? appMeta.provider : null;

  async function savePassword() {
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      toast.error("Passwords do not match.");
      return;
    }
    setSavingPassword(true);
    try {
      const result = await changePassword(password);
      if (!result.ok) {
        toast.error(result.error || "Could not change password.");
        return;
      }
      setPassword("");
      setConfirmPassword("");
      toast.success("Password changed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change password.");
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleConfirm() {
    setBusy(true);
    try {
      if (confirmAction === "signout") {
        await signOut();
        toast.success("Signed out.");
        router.push("/dashboard");
        router.refresh();
      } else if (confirmAction === "others") {
        await signOut("others");
        toast.success("Other sessions signed out.");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Action failed.";
      toast.error(message);
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  }

  return (
    <RequireAuth>
      <AppShell title="Settings" subtitle="Appearance, account preferences, and Supabase Auth security controls.">
        <div className="space-y-6">
          {(supabaseConfigMessage || !configured) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertCircle size={16} className="mr-2 inline" />
              {supabaseConfigMessage || "Supabase Auth is not configured."} Authentication security controls are unavailable until configured.
            </div>
          )}
          {apiConfigMessage && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertCircle size={16} className="mr-2 inline" />
              {apiConfigMessage}
            </div>
          )}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100">
                  <Palette size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Appearance</h3>
                  <p className="mt-0.5 text-sm muted">Choose the workspace theme.</p>
                </div>
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                {themes.map((option) => {
                  const Icon = option.icon;
                  const selected = mounted && theme === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setTheme(option.value)}
                      className={cn(
                        "flex items-center justify-center gap-2 rounded-lg border px-4 py-3 text-sm transition-colors",
                        selected
                          ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-slate-800 dark:text-brand-100"
                          : "hover:bg-slate-50 dark:hover:bg-slate-900"
                      )}
                    >
                      <Icon size={16} /> {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-300">
                  <UserCog size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Account preferences</h3>
                  <p className="mt-0.5 text-sm muted">Identity details from your MolDock account.</p>
                </div>
              </div>
              <div className="mt-5">
                <InfoRow label="Display name" value={displayName} />
                <InfoRow label="Email" value={user?.email || null} />
                <InfoRow label="Authentication provider" value={provider} />
              </div>
              <div className="mt-5">
                <Link href="/profile" className="text-sm text-brand-700 hover:underline dark:text-brand-100">
                  Edit profile information →
                </Link>
              </div>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                  <ShieldCheck size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Session information</h3>
                  <p className="mt-0.5 text-sm muted">Current Supabase Auth session metadata.</p>
                </div>
              </div>
              <div className="mt-5">
                <InfoRow label="Session status" value={session ? "Active" : "No active session"} />
                <InfoRow label="Token type" value={session?.token_type || null} />
                <InfoRow
                  label="Expires"
                  value={session?.expires_at ? formatDate(new Date(session.expires_at * 1000).toISOString()) : null}
                />
                <InfoRow label="Refresh token" value={session?.refresh_token ? "Available" : "Not available"} />
                <InfoRow label="Email confirmation" value={user?.email_confirmed_at ? formatDate(user.email_confirmed_at) : "Not confirmed"} />
              </div>
              <p className="mt-4 text-xs muted">Access and refresh token values are never rendered in the browser UI.</p>
            </div>

            <div className="panel p-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                  <KeyRound size={18} />
                </div>
                <div>
                  <h3 className="font-semibold">Security settings</h3>
                  <p className="mt-0.5 text-sm muted">Manage your Supabase Auth password and active sessions.</p>
                </div>
              </div>
              {configured ? (
                <form
                  className="mt-5 space-y-4"
                  onSubmit={(e) => { e.preventDefault(); void savePassword(); }}
                >
                  <div>
                    <label className="label" htmlFor="new-password">New password</label>
                    <input
                      id="new-password"
                      type="password"
                      className="input"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      minLength={8}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="confirm-password">Confirm new password</label>
                    <input
                      id="confirm-password"
                      type="password"
                      className="input"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      minLength={8}
                    />
                  </div>
                  <button className="btn-primary" type="submit" disabled={savingPassword}>
                    {savingPassword ? "Updating..." : "Change password"}
                  </button>
                </form>
              ) : (
                <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex gap-2">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  Password changes require a configured Supabase Auth project.
                </div>
              )}
            </div>
          </div>

          <div className="panel p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-semibold">Session actions</h3>
                <p className="mt-1 text-sm muted">Sign out of this device or revoke other sessions on your account.</p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button className="btn-secondary" onClick={() => setConfirmAction("others")} disabled={!configured || !user}>
                  Sign out other sessions
                </button>
                <button className="btn-primary" onClick={() => setConfirmAction("signout")}>
                  <LogOut size={16} /> Logout
                </button>
              </div>
            </div>
          </div>
        </div>

        <ConfirmDialog
          open={confirmAction !== null}
          title={confirmAction === "signout" ? "Sign out of MolDock?" : "Sign out other sessions?"}
          description={confirmAction === "signout"
            ? "You will need to sign in again with your MolDock account to access protected workspaces."
            : "Other sessions using this account will be signed out. This device remains signed in."}
          confirmLabel={confirmAction === "signout" ? "Sign out" : "Revoke sessions"}
          loading={busy}
          onConfirm={() => void handleConfirm()}
          onCancel={() => setConfirmAction(null)}
        />
      </AppShell>
    </RequireAuth>
  );
}
