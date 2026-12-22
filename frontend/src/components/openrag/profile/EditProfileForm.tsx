"use client";

import { useMemo, useState } from "react";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Mail,
  Globe,
  MapPin,
  Github,
  Twitter,
  Linkedin,
  Shield,
  RefreshCw,
  Save,
} from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import {
  PROFILE_VALIDATION,
  validateProfile,
  type UserProfile,
} from "@/data/profile";
import { WORKSPACE_MODES, type WorkspaceMode } from "@/data/rags";
import { userService } from "@/services/userService";
import { Field, InputWithIcon } from "./FormHelpers";
import { AvatarSection } from "./AvatarSection";
import { SkillsSection } from "./SkillsSection";

interface EditProfileFormProps {
  profile: UserProfile;
  onCancel: () => void;
  onSave: (profile: UserProfile) => void;
}

export function EditProfileForm({ profile, onCancel, onSave }: EditProfileFormProps) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState<UserProfile>(profile);
  const [skillInput, setSkillInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const errors = useMemo(() => validateProfile(draft), [draft]);
  const hasErrors = Object.keys(errors).length > 0;
  const isDirty = JSON.stringify(draft) !== JSON.stringify(profile);

  function update<K extends keyof UserProfile>(key: K, value: UserProfile[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function addSkill() {
    const trimmed = skillInput.trim();
    if (!trimmed) return;
    if (draft.skills.includes(trimmed)) {
      setSkillInput("");
      return;
    }
    if (draft.skills.length >= PROFILE_VALIDATION.skills.max) return;
    update("skills", [...draft.skills, trimmed]);
    setSkillInput("");
  }

  function removeSkill(skill: string) {
    update(
      "skills",
      draft.skills.filter((s) => s !== skill),
    );
  }

  function randomizeSeed() {
    const seed = Math.random().toString(36).slice(2, 10);
    update("avatarSeed", seed);
  }

  async function handleUploadAvatar(file: File) {
    setUploadingAvatar(true);
    try {
      const avatarUrl = await userService.uploadAvatar(file);
      update("avatarUrl", avatarUrl);
    } catch (err) {
      console.error("Error uploading avatar:", err);
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleRemoveAvatar() {
    setUploadingAvatar(true);
    try {
      await userService.removeAvatar();
      update("avatarUrl", null);
    } catch (err) {
      console.error("Error removing avatar:", err);
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (hasErrors || !isDirty) return;
    setSubmitting(true);
    try {
      const updated = await userService.updateProfile(draft);
      onSave(updated);
    } catch (err) {
      console.error("Error saving profile:", err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="px-6 py-6">
      {/* === Avatar section === */}
      <AvatarSection
        avatarStyle={draft.avatarStyle}
        avatarSeed={draft.avatarSeed}
        avatarUrl={draft.avatarUrl}
        onUpdateStyle={(style) => update("avatarStyle", style)}
        onUpdateSeed={(seed) => update("avatarSeed", seed)}
        onRandomizeSeed={randomizeSeed}
        onUploadAvatar={handleUploadAvatar}
        onRemoveAvatar={handleRemoveAvatar}
      />

      <Separator className="my-6 bg-white/5" />

      {/* === Identity === */}
      <section className="mb-6 space-y-4">
        <h3 className="mono mb-3 text-[10px] font-bold uppercase tracking-widest text-white/40">
          Identity
        </h3>

        <Field label="Username" error={errors.username} required>
          <Input
            value={draft.username}
            onChange={(e) => update("username", e.target.value)}
            placeholder="alex_architect"
            className="mono border-white/10 bg-black/40 text-sm text-[var(--accent-cyan)]"
          />
        </Field>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Headline" error={errors.headline}>
            <Input
              value={draft.headline}
              onChange={(e) => update("headline", e.target.value)}
              placeholder="Senior Data Engineer @ SOLERTIS"
              className="border-white/10 bg-black/40 text-sm text-white"
            />
          </Field>
          <Field label="Pronouns">
            <Input
              value={draft.pronouns}
              onChange={(e) => update("pronouns", e.target.value)}
              placeholder="she/her"
              className="mono border-white/10 bg-black/40 text-sm text-white"
            />
          </Field>
        </div>

        <Field
          label="Bio"
          error={errors.bio}
          hint={`${draft.bio.length} / ${PROFILE_VALIDATION.bio.max}`}
        >
          <Textarea
            value={draft.bio}
            onChange={(e) => update("bio", e.target.value)}
            rows={4}
            placeholder={t("profile.bioPlaceholder")}
            className="resize-none border-white/10 bg-black/40 text-sm text-white/80"
          />
        </Field>

        <div>
          <Label className="mono mb-2 block text-[9px] uppercase tracking-widest text-white/50">
            {t("profile.preferredRole")}
          </Label>
          <div className="flex flex-wrap gap-1.5">
            {WORKSPACE_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => update("preferredRole", mode.id as WorkspaceMode)}
                className={`mono flex items-center gap-1.5 border px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider transition-all ${
                  draft.preferredRole === mode.id
                    ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)]"
                    : "border-white/10 bg-black/40 text-white/40 hover:text-white"
                }`}
              >
                <Shield className="h-3 w-3" />
                {t(`header.role.${mode.id}`)}
              </button>
            ))}
          </div>
        </div>
      </section>

      <Separator className="my-6 bg-white/5" />

      {/* === Contact === */}
      <section className="mb-6 space-y-4">
        <h3 className="mono mb-3 text-[10px] font-bold uppercase tracking-widest text-white/40">
          Contact
        </h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Email" error={errors.email} required>
            <InputWithIcon icon={Mail}>
              <Input
                type="email"
                value={draft.email}
                onChange={(e) => update("email", e.target.value)}
                placeholder="you@solertis.io"
                className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
              />
            </InputWithIcon>
          </Field>
          <Field label="Location">
            <InputWithIcon icon={MapPin}>
              <Input
                value={draft.location}
                onChange={(e) => update("location", e.target.value)}
                placeholder="Buenos Aires, AR"
                className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
              />
            </InputWithIcon>
          </Field>
        </div>
        <Field label="Website" error={errors.website}>
          <InputWithIcon icon={Globe}>
            <Input
              value={draft.website}
              onChange={(e) => update("website", e.target.value)}
              placeholder="https://solertis.io/alex"
              className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
            />
          </InputWithIcon>
        </Field>
      </section>

      <Separator className="my-6 bg-white/5" />

      {/* === Skills === */}
      <SkillsSection
        skills={draft.skills}
        skillInput={skillInput}
        setSkillInput={setSkillInput}
        onAddSkill={addSkill}
        onRemoveSkill={removeSkill}
        error={errors.skills}
      />

      <Separator className="my-6 bg-white/5" />

      {/* === Socials === */}
      <section className="mb-6 space-y-4">
        <h3 className="mono mb-3 text-[10px] font-bold uppercase tracking-widest text-white/40">
          Socials
        </h3>
        <Field label="GitHub">
          <InputWithIcon icon={Github}>
            <Input
              value={draft.socials.github}
              onChange={(e) =>
                update("socials", { ...draft.socials, github: e.target.value })
              }
              placeholder="alex-architect"
              className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
            />
          </InputWithIcon>
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Twitter / X">
            <InputWithIcon icon={Twitter}>
              <Input
                value={draft.socials.twitter}
                onChange={(e) =>
                  update("socials", {
                    ...draft.socials,
                    twitter: e.target.value,
                  })
                }
                placeholder="alex_arch"
                className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
              />
            </InputWithIcon>
          </Field>
          <Field label="LinkedIn">
            <InputWithIcon icon={Linkedin}>
              <Input
                value={draft.socials.linkedin}
                onChange={(e) =>
                  update("socials", {
                    ...draft.socials,
                    linkedin: e.target.value,
                  })
                }
                placeholder="alex-architect"
                className="mono border-white/10 bg-black/40 pl-9 text-sm text-white"
              />
            </InputWithIcon>
          </Field>
        </div>
      </section>

      <DialogFooter className="mt-6 flex-row gap-3 border-t border-white/5 pt-5">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          className="mono border-white/15 bg-transparent text-[10px] uppercase tracking-wider text-white/60 hover:text-white"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={hasErrors || !isDirty || submitting}
          className="btn-cyber mono gap-2 text-[10px] uppercase tracking-wider disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting ? (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Saving...
            </>
          ) : (
            <>
              <Save className="h-3.5 w-3.5" /> Save Changes
            </>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
