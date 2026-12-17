"use client";

import { useState } from "react";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import { toast } from "sonner";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const configured = isSupabaseConfigured();

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const supabase = createClient();
    if (!supabase) {
      toast.error("Supabase is not configured.");
      return;
    }
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }
    setLoading(true);
    try {
      const origin = window.location.origin;
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${origin}/auth/callback?next=/dashboard`,
          data: { full_name: fullName || undefined },
        },
      });
      if (error) {
        toast.error(error.message);
        return;
      }
      setSubmitted(true);
      toast.success("Check your email to verify your account.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Account creation failed. Check your connection.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-6 py-10">
      <div className="w-full max-w-md panel p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
            <FlaskConical size={20} />
          </div>
          <div>
            <div className="font-semibold">MolDock</div>
            <div className="text-xs muted">Create your account</div>
          </div>
        </div>

        {!configured && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            Supabase is not configured. Use a new MolDock Supabase project (separate from Course Website).
          </div>
        )}

        {submitted ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
            <div className="font-medium">Verification email sent</div>
            <p className="mt-1">Confirm your email address to activate your MolDock account, then sign in.</p>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div>
              <label className="label" htmlFor="fullName">Full name (optional)</label>
              <input id="fullName" className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" />
            </div>
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </div>
            <div>
              <label className="label" htmlFor="password">Password</label>
              <input id="password" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" />
              <p className="mt-1 text-xs muted">At least 8 characters.</p>
            </div>
            <button className="btn-primary w-full justify-center" disabled={loading || !configured}>
              {loading ? "Creating account..." : "Create account"}
            </button>
          </form>
        )}

        <p className="mt-5 text-sm muted">
          Already have an account? <Link href="/login" className="text-brand-700 hover:underline dark:text-brand-100">Sign in</Link>
        </p>
      </div>
    </main>
  );
}
