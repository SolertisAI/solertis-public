"use client";

import { useState } from "react";
import { ArrowLeft, Pencil } from "lucide-react";
import { EditProfileDialog } from "./EditProfileDialog";
import type { UserProfile } from "@/data/profile";
import { ProfileAvatarCard } from "./profile/ProfileAvatarCard";
import { BadgesSection } from "./profile/BadgesSection";
import { ContactChipsList } from "./profile/ContactChipsList";
import { ParticipatedRagsList } from "./profile/ParticipatedRagsList";
import { ContributorModeToggle } from "./continuous-learning/ContributorModeToggle";

import { useLanguage } from "@/context/LanguageContext";

interface UserProfilePageProps {
  profile: UserProfile;
  userRags: any[]; // RagNetwork array
  readOnly?: boolean;
  onBack: () => void;
  onSave?: (profile: UserProfile) => void;
}

export function UserProfilePage({
  profile,
  userRags,
  readOnly = false,
  onBack,
  onSave,
}: UserProfilePageProps) {
  const { t } = useLanguage();
  const [editOpen, setEditOpen] = useState(false);

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      {/* Top stripe */}
      <div
        className="h-1 w-full"
        style={{
          background:
            "linear-gradient(90deg, transparent, var(--accent-purple), transparent)",
        }}
      />

      {/* Top nav bar */}
      <div className="sticky top-0 z-50 border-b border-white/5 bg-[#050506]/85 backdrop-blur-xl">
        <div className="w-full flex items-center justify-between px-4 py-3 md:px-12 lg:px-16 xl:px-20">
          <div className="pixel-clean text-xl tracking-tighter text-white md:text-2xl">
            SOLERTIS{" "}
            <span className="mono ml-2 text-[10px] font-sans tracking-normal text-white/30">
              {t("profile.identityHeader")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {!readOnly && (
              <button
                onClick={() => setEditOpen(true)}
                className="btn-cyber mono flex items-center gap-2 px-3 py-2 text-[10px] uppercase tracking-wider"
              >
                <Pencil className="h-3.5 w-3.5" /> {t("profile.editProfile")}
              </button>
            )}
            <button
              onClick={onBack}
              className="mono flex items-center gap-2 border border-white/10 bg-black/40 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <ArrowLeft className="h-4 w-4" /> {t("common.back")}
            </button>
          </div>
        </div>
      </div>

      {/* Background dot grid */}
      <div className="dot-background pointer-events-none fixed inset-0 opacity-30" />

      <main className="relative z-10 w-full px-4 py-12 md:px-12 lg:px-16 xl:px-20">
        <div className="flex flex-col lg:flex-row gap-10 w-full items-start">
          
          {/* Left Column: Avatar, Stats, Roles, Achievements (Sticky on desktop) */}
          <div className="w-full lg:w-80 xl:w-[380px] flex-shrink-0 space-y-8 lg:sticky lg:top-[70px]">
            {/* Profile Avatar Card */}
            <ProfileAvatarCard
              profile={profile}
              readOnly={readOnly}
            />

            {/* Badges Section */}
            <BadgesSection userBadges={profile.badges || []} />
          </div>

          {/* Right Column: Bio, Skills, Contact, RAG Node participations */}
          <div className="flex-1 w-full space-y-8 min-w-0">
            {/* About & Bio Card */}
            <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-6">
              <div>
                <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30 block mb-3">{t("profile.aboutUser")}</span>
                <p className="text-sm leading-relaxed text-white/80 whitespace-pre-line">
                  {profile.bio || t("profile.noBio")}
                </p>
              </div>

              {/* Skills */}
              {profile.skills.length > 0 && (
                <div className="border-t border-white/5 pt-5">
                  <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30 block mb-3">{t("profile.skillsIndex")}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {profile.skills.map((skill) => (
                      <span
                        key={skill}
                        className="mono border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-2.5 py-1 text-[9px] uppercase tracking-wider text-[var(--accent-cyan)]"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Social / Contact Chips Row */}
            <ContactChipsList profile={profile} />

            {/* Modo contribuidor (solo perfil propio) */}
            {!readOnly && (
              <div className="border border-white/5 bg-[#0a0a0c]/60 p-6">
                <ContributorModeToggle />
              </div>
            )}

            {/* Participated RAG Nodes */}
            <ParticipatedRagsList userRags={userRags} />
          </div>

        </div>
      </main>

      {!readOnly && onSave && (
        <EditProfileDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          profile={profile}
          onSave={onSave}
        />
      )}
    </div>
  );
}
