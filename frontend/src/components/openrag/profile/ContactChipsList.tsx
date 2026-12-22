"use client";

import { Mail, MapPin, Globe, Github, Twitter, Linkedin } from "lucide-react";
import type { UserProfile } from "@/data/profile";

interface ContactChipsListProps {
  profile: UserProfile;
}

export function ContactChipsList({ profile }: ContactChipsListProps) {
  return (
    <div className="flex flex-wrap gap-3">
      <ContactChip icon={Mail} value={profile.email} href={`mailto:${profile.email}`} />
      {profile.location && (
        <ContactChip icon={MapPin} value={profile.location} />
      )}
      {profile.website && (
        <ContactChip icon={Globe} value={profile.website} href={profile.website} external />
      )}
      {profile.socials.github && (
        <ContactChip icon={Github} value={`@${profile.socials.github}`} href={`https://github.com/${profile.socials.github}`} external />
      )}
      {profile.socials.twitter && (
        <ContactChip icon={Twitter} value={`@${profile.socials.twitter}`} href={`https://x.com/${profile.socials.twitter}`} external />
      )}
      {profile.socials.linkedin && (
        <ContactChip icon={Linkedin} value={`in/${profile.socials.linkedin}`} href={`https://linkedin.com/in/${profile.socials.linkedin}`} external />
      )}
    </div>
  );
}

interface ContactChipProps {
  icon: any;
  value: string;
  href?: string;
  external?: boolean;
}

function ContactChip({
  icon: Icon,
  value,
  href,
  external,
}: ContactChipProps) {
  const content = (
    <>
      <Icon className="h-3 w-3 text-white/40" />
      <span className="mono truncate text-[10px] text-white/60">{value}</span>
    </>
  );
  if (href) {
    return (
      <a
        href={href}
        target={external ? "_blank" : undefined}
        rel={external ? "noreferrer" : undefined}
        className="flex items-center gap-1.5 border border-white/8 bg-black/30 px-2 py-1 transition-colors hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
      >
        {content}
      </a>
    );
  }
  return (
    <div className="flex items-center gap-1.5 border border-white/8 bg-black/30 px-2 py-1">
      {content}
    </div>
  );
}
