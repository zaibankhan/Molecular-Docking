"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";

type AuthResult = { ok: boolean; error: string | null };

type AuthContextValue = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  configured: boolean;
  signOut: (scope?: "global" | "local" | "others") => Promise<void>;
  refresh: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
  updateProfile: (fullName: string) => Promise<AuthResult>;
  changePassword: (newPassword: string) => Promise<AuthResult>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const configured = isSupabaseConfigured();
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    let mounted = true;
    if (!supabase) {
      setLoading(false);
      return;
    }
    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;
      setSession(error ? null : data.session ?? null);
      setLoading(false);
    }).catch(() => {
      if (mounted) {
        setSession(null);
        setLoading(false);
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
    });
    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [supabase]);

  async function refresh() {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    setSession(data.session ?? null);
  }

  async function signOut(scope: "global" | "local" | "others" = "global") {
    if (supabase) {
      const { error } = await supabase.auth.signOut({ scope });
      if (error) throw error;
    }
    if (scope !== "others") setSession(null);
    else await refresh();
  }

  async function getAccessToken() {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }

  async function updateProfile(fullName: string): Promise<AuthResult> {
    if (!supabase) return { ok: false, error: "Supabase is not configured." };
    const clean = fullName.trim();
    if (!clean) return { ok: false, error: "Full name cannot be empty." };
    const { error } = await supabase.auth.updateUser({ data: { full_name: clean } });
    if (error) return { ok: false, error: error.message };
    await refresh();
    return { ok: true, error: null };
  }

  async function changePassword(newPassword: string): Promise<AuthResult> {
    if (!supabase) return { ok: false, error: "Supabase is not configured." };
    if (newPassword.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, error: error.message };
    await refresh();
    return { ok: true, error: null };
  }

  const value: AuthContextValue = {
    user: session?.user ?? null,
    session,
    loading,
    configured,
    signOut,
    refresh,
    getAccessToken,
    updateProfile,
    changePassword,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
