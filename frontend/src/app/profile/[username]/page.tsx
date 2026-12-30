"use client";

import { use } from "react";
import { useRouter } from "next/navigation";
import { UserProfilePage } from "@/components/openrag/UserProfilePage";
import { Footer } from "@/components/openrag/Footer";
import { useAuth } from "@/context/AuthContext";
import { snakeToCamelRag, type RagNetwork } from "@/data/rags";
import { useEffect, useState } from "react";
import { userService, authService } from "@/services";
import type { UserProfile } from "@/data/profile";
import type { ApiUser } from "@/types/api";
import { useLanguage } from "@/context/LanguageContext";

export default function ProfileRoute({ params }: { params: Promise<{ username: string }> }) {
  const resolvedParams = use(params);
  const { t } = useLanguage();
  const router = useRouter();
  const { profile, refreshProfile, user, loading: authLoading, requestLoginFromGuest } = useAuth();
  
  const [targetProfile, setTargetProfile] = useState<any>(null);
  const [userRags, setUserRags] = useState<RagNetwork[]>([]);
  const [isLoadingProfile, setIsLoadingProfile] = useState(true);

  useEffect(() => {
    let active = true;
    if (resolvedParams.username === profile?.username) {
      setTargetProfile(profile);
      setIsLoadingProfile(false);
    } else {
      userService.getUserByUsername(resolvedParams.username)
        .then(data => { if (active) setTargetProfile(data); })
        .catch(() => { if (active) setTargetProfile(null); })
        .finally(() => { if (active) setIsLoadingProfile(false); });
    }
    return () => { active = false; };
  }, [resolvedParams.username, profile]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    userService
      .getUserRags(resolvedParams.username)
      .then((rows) => {
        if (active) setUserRags(rows.map(snakeToCamelRag));
      })
      .catch(() => {
        if (active) setUserRags([]);
      });
    return () => { active = false; };
  }, [resolvedParams.username, user]);

  // Guard: espera auth.loading y en modo invitado muestra el CTA de registro.
  if (authLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[var(--bg-deep)] px-6">
        <span className="mono border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-amber)]">
          {t("guest.badge.readonly")}
        </span>
        <p className="max-w-md text-center text-sm text-white/60">
          {t("guest.reason.profile")}
        </p>
        <button
          onClick={() => requestLoginFromGuest(`/profile/${resolvedParams.username}`)}
          className="btn-cyber px-6 py-3 text-xs font-black uppercase tracking-widest"
        >
          {t("guest.loginButton")}
        </button>
      </div>
    );
  }

  if (isLoadingProfile) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }

  if (!targetProfile) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <h1 className="text-xl text-red-500 font-bold">{t("profile.notFound")}</h1>
        <button onClick={() => router.push("/")} className="text-[var(--accent-cyan)] hover:underline mt-4">
          {t("profile.backToHome")}
        </button>
      </div>
    );
  }

  const isOwnProfile = resolvedParams.username === profile?.username;

  const handleSave = async (updated: UserProfile) => {
    try {
      const apiPatch: Partial<ApiUser> = {
        username: updated.username,
        headline: updated.headline,
        bio: updated.bio,
        location: updated.location,
        website: updated.website,
        avatar_style: updated.avatarStyle,
        avatar_seed: updated.avatarSeed,
        preferred_role: updated.preferredRole,
        pronouns: updated.pronouns,
        skills: updated.skills,
        socials: {
          github: updated.socials?.github || "",
          twitter: updated.socials?.twitter || "",
          linkedin: updated.socials?.linkedin || "",
        },
      };
      await authService.updateMe(apiPatch);
      await refreshProfile();
    } catch (error) {
      console.error("Error al actualizar perfil:", error);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <UserProfilePage
        profile={targetProfile}
        userRags={userRags}
        readOnly={!isOwnProfile}
        onBack={() => router.push("/")}
        onSave={handleSave}
      />
      <Footer />
    </div>
  );
}
