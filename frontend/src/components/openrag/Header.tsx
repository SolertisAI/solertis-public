"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { Search, Plus, Bell, Shield, LogOut, Gift, CheckCheck } from "lucide-react";
import { WORKSPACE_MODES, type WorkspaceMode } from "@/data/rags";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { useLanguage } from "@/context/LanguageContext";
import { LanguageToggle } from "@/components/ui/LanguageToggle";
import { useNotifications } from "@/hooks/useNotifications";

interface HeaderProps {
  search: string;
  onSearchChange: (value: string) => void;
  workspaceMode: WorkspaceMode;
  onWorkspaceModeChange: (mode: WorkspaceMode) => void;
  onAvatarClick: () => void;
  avatarUrl: string;
  onNewNode: () => void;
}

export function Header({
  search,
  onSearchChange,
  workspaceMode,
  onWorkspaceModeChange,
  onAvatarClick,
  avatarUrl,
  onNewNode,
}: HeaderProps) {
  const { signOut, user, isGuest, requestLoginFromGuest } = useAuth();
  const { requireAuth } = useGuestGuard();
  const { t, lang } = useLanguage();
  const locale = lang === "zh" ? "zh-CN" : lang === "pt" ? "pt-BR" : lang;
  const {
    notifications,
    unreadCount,
    markAsRead,
    markAllAsRead,
    isMarkingAll,
  } = useNotifications(Boolean(user));
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notifOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNotifOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [notifOpen]);

  return (
    <header className="sticky top-0 z-50 border-b border-white/5 bg-[#050506]/80 backdrop-blur-xl">
      <div className="w-full flex flex-wrap items-center justify-between gap-4 px-4 py-3 md:px-12 lg:px-16 xl:px-20">
        {/* Logo */}
        <div className="flex items-center gap-3">
          <div className="flex flex-col leading-none" style={{ transform: 'scale(1.1)', transformOrigin: 'left center' }}>
            <span className="pixel text-sm text-[var(--accent-cyan)]">SOLERTIS</span>
            <span className="mono text-[8px] uppercase tracking-widest text-white/30">
              v1.0.0 · PHASE_5
            </span>
          </div>
          <LanguageToggle />
        </div>

        {/* Search bar */}
        <div className="order-3 w-full md:order-2 md:w-auto md:flex-1 md:max-w-2xl">
          <div className="group flex items-center gap-3 border border-white/10 bg-white/[0.03] px-4 py-2.5 transition-colors focus-within:border-[var(--accent-cyan)]/60 focus-within:bg-[var(--accent-cyan)]/[0.03]">
            <Search className="h-4 w-4 text-white/40 transition-colors group-focus-within:text-[var(--accent-cyan)]" />
            <input
              id="header-search"
              name="search"
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t("header.search")}
              aria-label={t("header.search")}
              className="mono w-full bg-transparent text-[11px] uppercase tracking-wider text-[var(--accent-cyan)] placeholder:text-white/30 focus:outline-none"
            />
            <kbd className="mono hidden border border-white/10 bg-black px-1.5 py-0.5 text-[9px] text-white/40 md:block">
              ⌘K
            </kbd>
          </div>
        </div>

        {/* Right cluster */}
        <div className="order-2 flex items-center gap-4 md:order-3">
          {/* Status indicator */}
          <div className="hidden items-center gap-2 lg:flex">
            <span className="pulse-dot inline-block h-2 w-2 rounded-full bg-[var(--accent-green)]" />
            <span className="mono text-[9px] font-bold uppercase tracking-widest text-[var(--accent-green)]">
              {t("header.portalOnline")}
            </span>
            {isGuest && (
              <span className="mono border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-[var(--accent-amber)]">
                {t("guest.badge.readonly")}
              </span>
            )}
          </div>

          {/* Workspace mode selector */}
          <div className="hidden items-center gap-1 border border-white/10 bg-black/40 p-0.5 md:flex">
            <Shield className="ml-1.5 h-3 w-3 text-white/40" />
            {WORKSPACE_MODES.map((mode) => (
              <button
                key={mode.id}
                onClick={() => onWorkspaceModeChange(mode.id)}
                className={`mono px-2 py-1 text-[9px] font-bold uppercase tracking-wider transition-all ${
                  workspaceMode === mode.id
                    ? "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                    : "text-white/40 hover:text-white"
                }`}
                style={
                  workspaceMode === mode.id
                    ? { color: mode.color, background: `${mode.color}15` }
                    : undefined
                }
              >
                {t(`header.role.${mode.id}`)}
              </button>
            ))}
          </div>

          {/* Mobile workspace mode select */}
          <div className="flex items-center gap-1 border border-white/10 bg-black/40 p-0.5 md:hidden">
            <Shield className="ml-1 h-3.5 w-3.5 text-white/40" />
            <select
              id="header-workspace-mode"
              name="workspaceMode"
              aria-label="Modo de espacio de trabajo"
              value={workspaceMode}
              onChange={(e) => onWorkspaceModeChange(e.target.value as WorkspaceMode)}
              className="mono bg-transparent text-[9px] font-bold uppercase tracking-wider text-[var(--accent-cyan)] py-1 pr-4 focus:outline-none cursor-pointer"
            >
              {WORKSPACE_MODES.map((m) => (
                <option key={m.id} value={m.id} className="bg-[#0a0a0c] text-white">
                  {t(`header.role.${m.id}`).split(" / ")[0]}
                </option>
              ))}
            </select>
          </div>

          {/* Quick actions */}
          <div className="flex items-center gap-2">
            <Link
              href="/early-adopter"
              data-clarity-label="header-btn-early-adopter-donations"
              className="mono flex h-9 items-center gap-1.5 border border-[#00ff9d]/40 bg-[#00ff9d]/10 px-2.5 text-[10px] font-bold uppercase tracking-wider text-[#00ff9d] transition-all hover:border-[#00ff9d] hover:bg-[#00ff9d]/20 hover:shadow-[0_0_12px_rgba(0,255,157,0.3)]"
              title={t("header.donationsFull")}
            >
              <Gift className="h-4 w-4" />
              <span className="hidden sm:inline">{t("header.donations")}</span>
            </Link>
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => {
                  if (!requireAuth("guest.reason.notifications")) return;
                  setNotifOpen((prev) => !prev);
                }}
                aria-label={t("header.notifications")}
                aria-expanded={notifOpen}
                className="relative flex h-9 w-9 items-center justify-center border border-white/10 bg-white/[0.02] text-white/50 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
                title={t("header.notifications")}
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span
                    data-testid="notification-badge"
                    className="mono absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-cyan)] px-1 text-[9px] font-black text-black"
                  >
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[90vw] border border-white/15 bg-[#0a0a0d] shadow-2xl z-50">
                  <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
                    <span className="mono text-[10px] font-bold uppercase tracking-wider text-white/80">
                      {t("header.notifications")}
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => markAllAsRead()}
                        disabled={isMarkingAll}
                        className="mono inline-flex items-center gap-1 text-[9px] uppercase tracking-wider text-[var(--accent-cyan)] hover:underline disabled:opacity-50"
                      >
                        <CheckCheck className="h-3 w-3" />
                        {t("header.markAllRead")}
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-white/5">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-6 text-center mono text-[10px] text-white/40">
                        {t("header.noNotifications")}
                      </div>
                    ) : (
                      notifications.map((notif) => {
                        const isUnread = !notif.read_at;
                        return (
                          <button
                            key={notif.id}
                            type="button"
                            onClick={() => {
                              if (isUnread) markAsRead(notif.id);
                            }}
                            className={`w-full px-3 py-2.5 text-left transition-colors hover:bg-white/[0.04] ${
                              isUnread ? "bg-[var(--accent-cyan)]/[0.05]" : ""
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="mono text-[10px] font-bold text-white/90">
                                {notif.title}
                              </span>
                              {isUnread && (
                                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-cyan)]" />
                              )}
                            </div>
                            <p className="mt-0.5 text-[11px] leading-snug text-white/60">
                              {notif.message}
                            </p>
                            <span className="mono mt-1 block text-[9px] text-white/30">
                              {new Date(notif.created_at).toLocaleString(locale)}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
            <button
              onClick={() => { if (requireAuth("guest.reason.newNode")) onNewNode(); }}
              aria-label={t("header.newNodeFull")}
              className="btn-cyber flex h-9 items-center gap-2 px-3 text-[10px] uppercase tracking-wider"
              title={t("header.newNodeFull")}
            >
              <Plus className="h-4 w-4" />
              <span className="hidden md:inline">{t("header.newNode")}</span>
            </button>
            {isGuest ? (
              <button
                onClick={() => requestLoginFromGuest()}
                className="mono flex h-9 items-center gap-2 border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-3 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
                title={t("guest.loginButton")}
              >
                {t("guest.loginButton")}
              </button>
            ) : (
              <>
            <button
              onClick={onAvatarClick}
              aria-label={t("header.viewProfile")}
              title={t("header.viewProfile")}
              className="group relative h-9 w-9 cursor-pointer overflow-hidden border border-[var(--accent-cyan)]/40 bg-black transition-all hover:border-[var(--accent-cyan)] hover:shadow-[0_0_12px_rgba(0,242,255,0.4)]"
            >
              <img
                src={avatarUrl}
                alt="User Avatar"
                className="h-full w-full"
              />
              {/* Hover overlay */}
              <div className="absolute inset-0 flex items-center justify-center bg-black/60 opacity-0 transition-opacity group-hover:opacity-100">
                <span className="mono text-[7px] font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
                  Profile
                </span>
              </div>
            </button>
            <button
              onClick={signOut}
              aria-label={t("header.logout")}
              className="flex h-9 w-9 items-center justify-center border border-white/10 bg-white/[0.02] text-white/50 transition-all hover:border-[var(--accent-red)] hover:text-[var(--accent-red)]"
              title={t("header.logout")}
            >
              <LogOut className="h-4 w-4" />
            </button>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

