"use client";

import { Plus, X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PROFILE_VALIDATION } from "@/data/profile";

interface SkillsSectionProps {
  skills: string[];
  skillInput: string;
  setSkillInput: (val: string) => void;
  onAddSkill: () => void;
  onRemoveSkill: (skill: string) => void;
  error?: string;
}

export function SkillsSection({
  skills,
  skillInput,
  setSkillInput,
  onAddSkill,
  onRemoveSkill,
  error,
}: SkillsSectionProps) {
  return (
    <section className="mb-6">
      <h3 className="mono mb-3 text-[10px] font-bold uppercase tracking-widest text-white/40">
        Skills{" "}
        <span className="text-white/30">
          ({skills.length} / {PROFILE_VALIDATION.skills.max})
        </span>
      </h3>
      <div className="mb-3 flex gap-2">
        <Input
          value={skillInput}
          onChange={(e) => setSkillInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onAddSkill();
            }
          }}
          placeholder="Escribe un skill y presiona Enter..."
          className="mono border-white/10 bg-black/40 text-sm text-white"
        />
        <Button
          type="button"
          onClick={onAddSkill}
          disabled={
            !skillInput.trim() ||
            skills.length >= PROFILE_VALIDATION.skills.max
          }
          className="mono border border-white/15 bg-black/40 text-[10px] uppercase tracking-wider text-white/60 hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
          variant="outline"
        >
          <Plus className="h-4 w-4 mr-1.5" /> Add
        </Button>
      </div>
      {error && (
        <p className="mono mb-2 text-[10px] text-[var(--accent-red)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {skills.map((skill) => (
          <span
            key={skill}
            className="mono flex items-center gap-1.5 border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-2 py-1 text-[10px] uppercase tracking-wider text-[var(--accent-cyan)]"
          >
            {skill}
            <button
              type="button"
              onClick={() => onRemoveSkill(skill)}
              className="text-white/40 transition-colors hover:text-[var(--accent-red)]"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {skills.length === 0 && (
          <span className="mono text-[10px] uppercase tracking-widest text-white/30">
            No skills yet
          </span>
        )}
      </div>
    </section>
  );
}
