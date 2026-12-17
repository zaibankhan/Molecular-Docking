import { Suspense } from "react";
import { LoginForm } from "./login-form";

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="min-h-screen flex items-center justify-center px-6"><div className="panel p-6 text-sm muted">Loading...</div></main>}>
      <LoginForm />
    </Suspense>
  );
}
