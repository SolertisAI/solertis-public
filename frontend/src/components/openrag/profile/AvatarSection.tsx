"use client";

import { useRef } from "react";
import { RefreshCw, Upload, X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AVATAR_STYLES, buildAvatarUrl, type AvatarStyle } from "@/data/profile";

interface AvatarSectionProps {
  avatarStyle: AvatarStyle;
  avatarSeed: string;
  avatarUrl: string | null;
  onUpdateStyle: (style: AvatarStyle) => void;
  onUpdateSeed: (seed: string) => void;
  onRandomizeSeed: () => void;
  onUploadAvatar: (file: File) => Promise<void>;
  onRemoveAvatar: () => Promise<void>;
}

export function AvatarSection({
  avatarStyle,
  avatarSeed,
  avatarUrl,
  onUpdateStyle,
  onUpdateSeed,
  onRandomizeSeed,
  onUploadAvatar,
  onRemoveAvatar,
}: AvatarSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      onUploadAvatar(file);
      // Reset input so the same file can be re-selected
      e.target.value = "";
    }
  }

  return (
    <section className="mb-6">
      <h3 className="mono mb-3 text-[10px] font-bold uppercase tracking-widest text-white/40">
        Avatar
      </h3>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        {/* Preview */}
        <div className="flex flex-shrink-0 items-center justify-center">
          <div className="h-24 w-24 rounded-full bg-gradient-to-br from-[var(--accent-purple)] to-[var(--accent-cyan)] p-1 shadow-[0_0_20px_rgba(176,38,255,0.2)]">
            <div className="h-full w-full overflow-hidden rounded-full border-2 border-black bg-black">
              <img
                src={buildAvatarUrl(avatarStyle, avatarSeed, "000000", avatarUrl)}
                alt="Avatar preview"
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        </div>

        {/* Controls */}
        <div className="flex-grow space-y-3">
          {/* Upload button */}
          <div className="flex gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              className="mono border-white/15 bg-black/40 text-[10px] uppercase tracking-wider text-white/60 hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <Upload className="h-3 w-3 mr-1.5" /> Upload Photo
            </Button>
            {avatarUrl && (
              <Button
                type="button"
                variant="outline"
                onClick={onRemoveAvatar}
                className="mono border-white/15 bg-black/40 text-[10px] uppercase tracking-wider text-white/60 hover:border-red-500 hover:text-red-400"
              >
                <X className="h-3 w-3 mr-1.5" /> Remove
              </Button>
            )}
          </div>

          <div>
            <Label className="mono mb-1.5 block text-[9px] uppercase tracking-widest text-white/50">
              Style
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {AVATAR_STYLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onUpdateStyle(s.id as AvatarStyle)}
                  className={`mono border px-2 py-1 text-[9px] uppercase tracking-wider transition-all ${
                    avatarStyle === s.id
                      ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)]"
                      : "border-white/10 bg-black/40 text-white/40 hover:text-white"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <div className="flex-grow">
              <Label className="mono mb-1.5 block text-[9px] uppercase tracking-widest text-white/50">
                Seed
              </Label>
              <Input
                value={avatarSeed}
                onChange={(e) => onUpdateSeed(e.target.value)}
                className="mono border-white/10 bg-black/40 text-xs text-[var(--accent-cyan)]"
              />
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                onClick={onRandomizeSeed}
                className="mono border-white/15 bg-black/40 text-[10px] uppercase tracking-wider text-white/60 hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
              >
                <RefreshCw className="h-3 w-3 mr-1.5 animate-spin-hover" /> Random
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
