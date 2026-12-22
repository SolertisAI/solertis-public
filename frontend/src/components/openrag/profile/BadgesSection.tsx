"use client";

import Link from "next/link";
import { Award, CheckSquare, Database, MessageSquare, GitFork, Code2, Coins, Zap, ShieldCheck } from "lucide-react";

import { useLanguage } from "@/context/LanguageContext";

interface Badge {
  id: string;
  icon: any;
  gradient: string;
  border: string;
  iconColor: string;
  glow?: string;
  href?: string;
}

const BADGES: Badge[] = [
  {
    id: "FIRST_RAG",
    icon: Database,
    gradient: "from-[var(--accent-purple)]/20 to-[var(--accent-purple)]/5",
    border: "border-[var(--accent-purple)]/30",
    iconColor: "text-[var(--accent-purple)]",
    glow: "shadow-[0_0_15px_rgba(176,38,255,0.2)]",
  },
  {
    id: "FIRST_CONTRIBUTION",
    icon: CheckSquare,
    gradient: "from-[var(--accent-green)]/20 to-green-700/5",
    border: "border-[var(--accent-green)]/30",
    iconColor: "text-[var(--accent-green)]",
    glow: "shadow-[0_0_15px_rgba(16,185,129,0.2)]",
  },
  {
    id: "FIRST_DISCUSSION",
    icon: MessageSquare,
    gradient: "from-blue-500/20 to-blue-700/5",
    border: "border-blue-500/30",
    iconColor: "text-blue-500",
    glow: "shadow-[0_0_15px_rgba(59,130,246,0.2)]",
  },
  {
    id: "FIRST_FORK",
    icon: GitFork,
    gradient: "from-orange-500/20 to-orange-700/5",
    border: "border-orange-500/30",
    iconColor: "text-orange-500",
    glow: "shadow-[0_0_15px_rgba(249,115,22,0.2)]",
  },
  {
    id: "FIRST_CODE",
    icon: Code2,
    gradient: "from-yellow-500/20 to-yellow-700/5",
    border: "border-yellow-500/30",
    iconColor: "text-yellow-500",
    glow: "shadow-[0_0_15px_rgba(234,179,8,0.2)]",
  },
  {
    id: "CONTRIBUIDOR",
    icon: Coins,
    gradient: "from-[#00ff9d]/25 to-[#00ff9d]/5",
    border: "border-[#00ff9d]/40",
    iconColor: "text-[#00ff9d]",
    glow: "shadow-[0_0_15px_rgba(0,255,157,0.25)]",
    href: "/payment?mode=donation&amount=20&tier=Contribuidor",
  },
  {
    id: "INVERSOR",
    icon: Zap,
    gradient: "from-[#8b5cf6]/25 to-[#8b5cf6]/5",
    border: "border-[#8b5cf6]/40",
    iconColor: "text-[#8b5cf6]",
    glow: "shadow-[0_0_15px_rgba(139,92,246,0.25)]",
    href: "/payment?mode=donation&amount=50&tier=Inversor",
  },
  {
    id: "DIGNATARIO",
    icon: ShieldCheck,
    gradient: "from-[#00f2ff]/25 to-[#00f2ff]/5",
    border: "border-[#00f2ff]/40",
    iconColor: "text-[#00f2ff]",
    glow: "shadow-[0_0_15px_rgba(0,242,255,0.25)]",
    href: "/payment?mode=donation&amount=300&tier=Dignatario",
  },
];

interface BadgesSectionProps {
  userBadges: string[];
}

const LEGACY_REMOVED_BADGES = new Set([
  "EXPERTO",
  "ESPECIALISTA",
  "EXPERT",
  "EXPERTO_CALIFICADO",
]);

export function BadgesSection({ userBadges }: BadgesSectionProps) {
  const { t } = useLanguage();
  const knownIds = new Set(BADGES.map((b) => b.id));
  const dynamicBadges: Badge[] = userBadges
    .filter((id) => !knownIds.has(id) && !LEGACY_REMOVED_BADGES.has(id.toUpperCase()))
    .map((id) => ({
      id,
      icon: Award,
      gradient: "from-[var(--accent-gold)]/20 to-[var(--accent-gold)]/5",
      border: "border-[var(--accent-gold)]/30",
      iconColor: "text-[var(--accent-gold)]",
      glow: "shadow-[0_0_15px_rgba(255,184,0,0.2)]",
    }));

  const earnedBadges = [
    ...BADGES.filter((b) => userBadges.includes(b.id)),
    ...dynamicBadges,
  ];
  const unearnedBadges = BADGES.filter((b) => !userBadges.includes(b.id));

  const getBadgeTitle = (id: string) => {
    const key = `profile.badge.${id}.title`;
    const val = t(key);
    return val === key ? id.replace(/_/g, " ") : val;
  };

  const getBadgeDesc = (id: string) => {
    const key = `profile.badge.${id}.desc`;
    const val = t(key);
    return val === key ? "" : val;
  };

  return (
    <div className="space-y-6">
      {/* Earned Badges */}
      <div className="border border-white/5 bg-[#0a0a0c]/60 p-5 space-y-4">
        <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest text-white/80 border-b border-white/5 pb-2">
          <Award className="h-4 w-4 text-[var(--accent-gold)]" /> {t("profile.badges.earnedTitle")}
        </h3>
        {earnedBadges.length === 0 ? (
          <p className="text-[10px] text-white/40">{t("profile.badges.emptyEarned")}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {earnedBadges.map((badge) => {
              const Icon = badge.icon;
              const title = getBadgeTitle(badge.id);
              const description = getBadgeDesc(badge.id);
              return (
                <div
                  key={badge.id}
                  title={description ? `${title}: ${description}` : title}
                  className="group relative overflow-hidden border border-white/5 bg-black/40 p-2 text-center transition-all hover:border-[var(--accent-gold)]"
                >
                  <div className={`badge-icon-wrap mx-auto relative mb-1.5 flex h-10 w-10 items-center justify-center bg-gradient-to-br ${badge.gradient} ${badge.border} ${badge.glow ?? ""}`}
                    style={{ clipPath: "polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)" }}>
                    <Icon className={`h-4 w-4 ${badge.iconColor}`} />
                  </div>
                  <h4 className="text-[9px] font-bold text-white truncate">{title}</h4>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Unearned Badges */}
      {unearnedBadges.length > 0 && (
        <div className="border border-white/5 bg-[#0a0a0c]/60 p-5 space-y-4">
          <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest text-white/30 border-b border-white/5 pb-2">
            <Award className="h-4 w-4 text-white/20" /> {t("profile.badges.unearnedTitle")}
          </h3>
          <div className="grid grid-cols-3 gap-2 opacity-40 grayscale">
            {unearnedBadges.map((badge) => {
              const Icon = badge.icon;
              const title = getBadgeTitle(badge.id);
              const description = getBadgeDesc(badge.id);
              const cardContent = (
                <>
                  <div className="badge-icon-wrap relative mb-1 flex h-8 w-8 items-center justify-center bg-white/5 border border-white/10 mx-auto"
                    style={{ clipPath: "polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)" }}>
                    <Icon className="h-4 w-4 text-white/30" />
                  </div>
                  <h4 className="text-[8px] font-medium text-white/50 truncate">{title}</h4>
                </>
              );

              if (badge.href) {
                return (
                  <Link
                    key={badge.id}
                    href={badge.href}
                    title={description ? `${title}: ${description}` : title}
                    className="border border-white/5 bg-black/40 p-1.5 text-center transition-all hover:border-white/30 hover:opacity-100"
                  >
                    {cardContent}
                  </Link>
                );
              }

              return (
                <div
                  key={badge.id}
                  title={description ? `${title}: ${description}` : title}
                  className="border border-white/5 bg-black/40 p-1.5 text-center"
                >
                  {cardContent}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
