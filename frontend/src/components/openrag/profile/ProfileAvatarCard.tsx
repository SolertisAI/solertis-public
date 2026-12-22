"use client";

import Link from "next/link";
import { Wallet, Shield, Gift } from "lucide-react";
import { buildAvatarUrl, type UserProfile } from "@/data/profile";
import { useLanguage } from "@/context/LanguageContext";

interface ProfileAvatarCardProps {
  profile: UserProfile;
  readOnly: boolean;
}

export function ProfileAvatarCard({ profile, readOnly }: ProfileAvatarCardProps) {
  const { t } = useLanguage();
  const preferredRoleLabel = t(`header.role.${profile.preferredRole}`);
  const headlineDisplay =
    profile.headline === "Miembro de Solertis" || !profile.headline
      ? t("profile.defaultHeadline")
      : profile.headline;

  return (
    <div className="relative border border-white/5 bg-[#0a0a0c]/60 p-6 flex flex-col items-center gap-6">
      {/* Background glow */}
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-32 w-32 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent-purple)]/10 blur-2xl" />

      {/* Avatar & Credits */}
      <div className="relative z-10 flex flex-col items-center gap-4">
        <div className="h-32 w-32 rounded-full bg-gradient-to-br from-[var(--accent-purple)] to-[var(--accent-cyan)] p-1 shadow-[0_0_30px_rgba(176,38,255,0.2)]">
          <div className="h-full w-full overflow-hidden rounded-full border-4 border-black bg-black">
            <img
              src={buildAvatarUrl(profile.avatarStyle, profile.avatarSeed, "000000", profile.avatarUrl)}
              alt="User Avatar"
              className="h-full w-full object-cover"
            />
          </div>
        </div>
        {!readOnly && (
          <div className="flex flex-col items-center gap-2">
            <Link
              href="/payment"
              className="flex items-center gap-2 border border-white/10 bg-black/80 px-4 py-1.5 rounded-full shadow-xl transition-all hover:border-[var(--accent-green)]/60 hover:shadow-[0_0_12px_rgba(0,255,157,0.2)]"
            >
              <Wallet className="h-4 w-4 text-[var(--accent-green)]" />
              <span className="mono text-xs font-black tracking-widest text-white">
                ${profile.credits.toFixed(2)}
              </span>
            </Link>
            <Link
              href="/early-adopter"
              className="mono inline-flex items-center gap-1.5 border border-[#00ff9d]/30 bg-[#00ff9d]/10 px-3 py-1 rounded-full text-[9px] font-bold uppercase tracking-widest text-[#00ff9d] transition-all hover:border-[#00ff9d] hover:bg-[#00ff9d]/20"
            >
              <Gift className="h-3 w-3" />
              {t("profile.donateAndBadges")}
            </Link>
          </div>
        )}
      </div>

      {/* Profile Meta */}
      <div className="relative z-10 text-center w-full">
        <div className="mb-2 flex flex-wrap items-center justify-center gap-2">
          <h1 className="text-2xl font-extrabold tracking-tight text-white">
            {profile.username}
          </h1>
          {profile.pronouns && (
            <span className="mono border border-white/10 bg-black/40 px-2 py-0.5 text-[8px] uppercase tracking-widest text-white/40">
              {profile.pronouns}
            </span>
          )}
        </div>
        <p className="mono text-xs text-[var(--accent-purple)]">
          {headlineDisplay}
        </p>
        <div className="mt-4 border-t border-white/5 pt-4">
          <div className="mono text-[8px] uppercase tracking-widest text-white/30 mb-2">{t("profile.preferredRole")}</div>
          <span className="mono inline-flex items-center gap-1.5 border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-[var(--accent-cyan)]">
            <Shield className="h-3 w-3" />
            {preferredRoleLabel}
          </span>
        </div>
      </div>

      {/* Profile Stats */}
      <div className="grid grid-cols-2 gap-2 border-t border-white/5 pt-4 w-full text-center">
        <div className="flex flex-col">
          <span className="mono text-xl font-black text-white">
            {profile.stats.ragsCreated}
          </span>
          <span className="text-[7px] font-bold uppercase tracking-widest text-white/40 leading-none mt-1">
            {t("profile.statsNodes")}
          </span>
        </div>
        <div className="flex flex-col border-l border-white/5">
          <span className="mono text-xl font-black text-white">
            {profile.stats.contributions}
          </span>
          <span className="text-[7px] font-bold uppercase tracking-widest text-white/40 leading-none mt-1">
            {t("profile.statsContribs")}
          </span>
        </div>
      </div>
    </div>
  );
}
