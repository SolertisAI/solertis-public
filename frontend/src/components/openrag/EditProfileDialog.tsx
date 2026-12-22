"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { User } from "lucide-react";
import { type UserProfile } from "@/data/profile";
import { EditProfileForm } from "./profile/EditProfileForm";

interface EditProfileDialogProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  profile: UserProfile;
  onSave: (profile: UserProfile) => void;
}

export function EditProfileDialog({
  open,
  onOpenChange,
  profile,
  onSave,
}: EditProfileDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="cyber-scroll max-h-[92vh] w-[95vw] max-w-3xl overflow-y-auto border border-white/10 bg-[#0a0a0c] p-0">
        {/* Top accent stripe */}
        <div
          className="h-1 w-full"
          style={{
            background:
              "linear-gradient(90deg, transparent, var(--accent-cyan), transparent)",
          }}
        />

        <DialogHeader className="border-b border-white/5 px-6 pb-4 pt-5">
          <DialogTitle className="pixel-clean flex items-center gap-3 text-xl uppercase tracking-wider">
            <User className="h-5 w-5 text-[var(--accent-cyan)]" />
            Edit Profile
          </DialogTitle>
          <DialogDescription className="mono text-[10px] uppercase tracking-widest text-white/40">
            {">> IDENTITY_VAULT // SELF_SERVICE_EDIT"}
          </DialogDescription>
        </DialogHeader>

        {open && (
          <EditProfileForm
            profile={profile}
            onCancel={() => onOpenChange(false)}
            onSave={(next) => {
              onSave(next);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}


