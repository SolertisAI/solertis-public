"use client";

import { Mail, MapPin, Globe, Github, Twitter, Linkedin } from "lucide-react";
import type { UserProfile } from "@/data/profile";

const MAX_URL_LENGTH = 2048;

export function getSafeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

interface ContactChipsListProps {
  profile: UserProfile;
}

export function ContactChipsList({ profile }: ContactChipsListProps) {
  const safeEmail = profile.email?.trim();
  const safeWebsite = getSafeHttpUrl(profile.website);
  const githubHandle = profile.socials.github?.trim().replace(/^@+/, "");
  const twitterHandle = profile.socials.twitter?.trim().replace(/^@+/, "");
  const linkedinHandle = profile.socials.linkedin?.trim().replace(/^@+/, "");

  return (
    <div className="flex flex-wrap gap-3">
      {safeEmail && (
        <ContactChip icon={Mail} value={safeEmail} href={`mailto:${safeEmail}`} />
      )}
      {profile.location && (
        <ContactChip icon={MapPin} value={profile.location} />
      )}
      {safeWebsite && (
        <ContactChip
          icon={Globe}
          value={profile.website.trim()}
          href={safeWebsite}
          external
        />
      )}
      {githubHandle && (
        <ContactChip
          icon={Github}
          value={`@${githubHandle}`}
          href={`https://github.com/${encodeURIComponent(githubHandle)}`}
          external
        />
      )}
      {twitterHandle && (
        <ContactChip
          icon={Twitter}
          value={`@${twitterHandle}`}
          href={`https://x.com/${encodeURIComponent(twitterHandle)}`}
          external
        />
      )}
      {linkedinHandle && (
        <ContactChip
          icon={Linkedin}
          value={`in/${linkedinHandle}`}
          href={`https://linkedin.com/in/${encodeURIComponent(linkedinHandle)}`}
          external
        />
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
        rel={external ? "noopener noreferrer" : undefined}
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
