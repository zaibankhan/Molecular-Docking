"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FlaskConical, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";

export default function SignupPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [confirmationSent, setConfirmationSent] = useState(false);
  const configured = isSupabaseConfigured();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      toast.error("Passwords do not match.");
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      toast.error("Supabase authentication is not configured.");
      return;
    }
    setLoading(true);
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { full_name: fullName.trim() },
        emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard`,
      },
    });
    setLoading(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    if (data.session) {
      toast.success("Account created successfully.");
      router.replace("/dashboard");
      router.refresh();
      return;
    }
    setConfirmationSent(true);
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-6 py-10">
      <div className="w-full max-w-md panel p-8">
        <div className="flex items-center gap-3 mb-7">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 text-white">
            <FlaskConical size={21} />
          </div>
          <div>
            <div className="text-lg font-semibold">MolDock</div>
            <div className="text-xs muted">Scientific Workspace</div>
          </div>
        </div>
        {confirmationSent ? (
          <div>
            <h1 className="text-2xl font-semibold">Verify your email</h1>
            <p className="muted mt-2 text-sm">We sent a confirmation link to <strong>{email}</strong>. Open that email to activate your account, then sign in.</p>
            <Link href="/login" className="btn-primary mt-6 w-full justify-center">Go to sign in</Link>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">Create your account</h1>
            <p className="muted mt-1 mb-6 text-sm">Register to save and manage your molecular docking work.</p>
            {!configured && (
              <div role="alert" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                Supabase is not configured. Check NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in Vercel.
              </div>
            )}
            <form onSubmit={onSubmit} className="space-y-4">
              <div>
                <label className="label" htmlFor="fullName">Full name</label>
                <input id="fullName" className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required autoComplete="name" />
              </div>
              <div>
                <label className="label" htmlFor="email">Email</label>
                <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
              </div>
              <div>
                <label className="label" htmlFor="password">Password</label>
                <div className="relative">
                  <input id="password" className="input pr-11" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" />
                  <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 muted" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
                <p className="muted mt-1 text-xs">Use at least 8 characters.</p>
              </div>
              <div>
                <label className="label" htmlFor="confirmPassword">Confirm password</label>
                <input id="confirmPassword" className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required autoComplete="new-password" />
              </div>
              <button className="btn-primary w-full justify-center" disabled={loading || !configured}>
                {loading ? "Creating account..." : "Create account"}
              </button>
            </form>
          </>
        )}
        <p className="mt-6 text-center text-sm muted">
          Already have an account? <Link href="/login" className="text-brand-700 hover:underline dark:text-brand-100">Sign in</Link>
        </p>
      </div>
    </main>
  );
}
