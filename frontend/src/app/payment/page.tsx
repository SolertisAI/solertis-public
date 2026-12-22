"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { Footer } from "@/components/openrag/Footer";
import { useAuth } from "@/context/AuthContext";
import type { UserProfile } from "@/data/profile";

const PaymentGatewayPage = dynamic(
  () =>
    import("@/components/openrag/PaymentGatewayPage").then(
      (m) => m.PaymentGatewayPage
    ),
  {
    loading: () => (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    ),
    ssr: false,
  }
);

function PaymentContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, profile, loading, refreshProfile } = useAuth();

  const mode = searchParams.get("mode") || "deposit";
  const initialAmount = searchParams.get("amount") || "";
  const initialTier = searchParams.get("tier") || "";

  // Guard de sesión: espera a auth.loading y redirige al invitado sin DEFAULT_PROFILE.
  if (loading || (user && !profile)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }
  if (!user || !profile) {
    router.replace("/?auth=1&returnTo=%2Fpayment");
    return null;
  }

  const activeProfile: UserProfile = profile;

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <PaymentGatewayPage
        profile={activeProfile}
        initialMode={mode}
        initialAmount={initialAmount}
        initialTier={initialTier}
        onBack={() => {
          router.back();
        }}
        onPaymentSuccess={(newCredits) => {
          if (refreshProfile) refreshProfile();
        }}
      />
      <Footer />
    </div>
  );
}

export default function PaymentRoute() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]">
          <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
        </div>
      }
    >
      <PaymentContent />
    </Suspense>
  );
}
