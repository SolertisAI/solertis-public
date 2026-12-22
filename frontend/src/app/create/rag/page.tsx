"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CreateRagPage } from "@/components/openrag/CreateRagPage";
import { useAuth } from "@/context/AuthContext";

function CreateRagContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const forkFrom = searchParams.get("fork");
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      router.push("/");
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
        <div className="h-8 w-8 animate-pulse rounded-full bg-white/10" />
      </div>
    );
  }

  if (!user) return null;

  return (
    <CreateRagPage
      forkFrom={forkFrom}
      onBack={() => router.push("/")}
    />
  );
}

export default function CreateRagRoute() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
          <div className="h-8 w-8 animate-pulse rounded-full bg-white/10" />
        </div>
      }
    >
      <CreateRagContent />
    </Suspense>
  );
}
