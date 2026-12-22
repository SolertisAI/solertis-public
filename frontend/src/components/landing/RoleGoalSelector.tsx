"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { StickerArrow } from "./StickerArrow";
import { useLanguage } from "@/context/LanguageContext";

export type LandingRole = "programador" | "profesional";
export type LandingGoal = "ayuda" | "monetizar";

interface Option<T extends string> {
  value: T;
  labelKey: string;
}

const ROLE_OPTIONS: Option<LandingRole>[] = [
  { value: "programador", labelKey: "landing.selector.role.programador" },
  { value: "profesional", labelKey: "landing.selector.role.profesional" },
];

const GOAL_OPTIONS: Option<LandingGoal>[] = [
  { value: "ayuda", labelKey: "landing.selector.goal.ayuda" },
  { value: "monetizar", labelKey: "landing.selector.goal.monetizar" },
];

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

interface InlineSelectProps<T extends string> {
  id: string;
  ariaLabel: string;
  value: T;
  options: Option<T>[];
  isOpen: boolean;
  highlightedIndex: number;
  isDemoActive: boolean;
  onToggle: () => void;
  onSelect: (value: T) => void;
  onHighlight: (index: number) => void;
  onClose: () => void;
  onUserInteract: () => void;
  accentColor: string;
  sticker: "down" | "diagonal";
  selectorDelay: number;
  stickerDelay: number;
}

function InlineSelect<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  isOpen,
  highlightedIndex,
  isDemoActive,
  onToggle,
  onSelect,
  onHighlight,
  onClose,
  onUserInteract,
  accentColor,
  sticker,
  selectorDelay,
  stickerDelay,
}: InlineSelectProps<T>) {
  const { t } = useLanguage();
  const prefersReducedMotion = useReducedMotion();
  const containerRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listboxId = `${id}-listbox`;

  const selectedOption = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, onClose]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    onUserInteract();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        onToggle();
      } else {
        onHighlight((highlightedIndex + 1) % options.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        onToggle();
      } else {
        onHighlight((highlightedIndex - 1 + options.length) % options.length);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (isOpen) {
        const chosen = options[highlightedIndex];
        if (chosen) onSelect(chosen.value);
      } else {
        onToggle();
      }
    } else if (e.key === "Escape") {
      if (isOpen) {
        e.preventDefault();
        onClose();
        buttonRef.current?.focus();
      }
    } else if (e.key === "Tab" && isOpen) {
      onClose();
    }
  };

  return (
    <span ref={containerRef} className="relative inline-block align-baseline mx-1 my-1.5">
      {/* Step 5 (0.40s): Sticker arrow with playful rotation and soft spring bounce */}
      {sticker === "down" ? (
        <motion.span
          aria-hidden="true"
          initial={prefersReducedMotion ? false : { opacity: 0, y: -18, scale: 0.72, rotate: -22 }}
          animate={{ opacity: 1, y: 0, scale: 1, rotate: -6 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 320, damping: 16, mass: 0.8, delay: stickerDelay }
          }
          className="pointer-events-none absolute -top-12 sm:-top-16 md:-top-[76px] left-1/2 -translate-x-1/2 z-20"
        >
          <StickerArrow variant="down" />
        </motion.span>
      ) : (
        <motion.span
          aria-hidden="true"
          initial={prefersReducedMotion ? false : { opacity: 0, x: 14, y: 16, scale: 0.72, rotate: -20 }}
          animate={{ opacity: 1, x: 0, y: 0, scale: 1, rotate: -4 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 320, damping: 16, mass: 0.8, delay: stickerDelay }
          }
          className="pointer-events-none absolute -bottom-12 sm:-bottom-14 md:-bottom-16 -right-1 sm:-right-8 md:-right-12 z-20"
        >
          <StickerArrow variant="diagonal" />
        </motion.span>
      )}

      {/* Step 4 (0.30s): Selector box */}
      <motion.span
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{
          duration: prefersReducedMotion ? 0 : 0.36,
          delay: prefersReducedMotion ? 0 : selectorDelay,
          ease: EASE_OUT,
        }}
        className="inline-block"
      >
        <button
          ref={buttonRef}
          id={id}
          type="button"
          role="combobox"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-activedescendant={isOpen ? `${listboxId}-opt-${highlightedIndex}` : undefined}
          onClick={() => {
            onUserInteract();
            onToggle();
          }}
          onKeyDown={handleKeyDown}
          className={`group relative inline-flex items-center gap-2 rounded-lg border-2 bg-[#0d0d12] px-3 sm:px-4 py-1 sm:py-1.5 font-extrabold text-white transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00f2ff] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050506] cursor-pointer ${
            isOpen
              ? "shadow-[0_0_24px_rgba(0,242,255,0.28)]"
              : "hover:bg-[#14141c]"
          }`}
          style={{
            borderColor: isOpen ? accentColor : "rgba(255, 255, 255, 0.32)",
          }}
        >
          <span style={{ color: accentColor }}>{t(selectedOption.labelKey)}</span>
          <ChevronDown
            className={`h-4 w-4 sm:h-5 sm:w-5 shrink-0 transition-transform duration-200 ${
              isOpen ? "rotate-180" : ""
            }`}
            style={{ color: accentColor }}
            aria-hidden="true"
          />
        </button>
      </motion.span>

      {isOpen && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 top-full z-40 mt-2 min-w-full w-max max-w-[85vw] overflow-hidden rounded-xl border border-white/20 bg-[#0f0f15]/98 p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.75)] backdrop-blur-md text-left"
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHighlighted = idx === highlightedIndex;
            return (
              <li
                key={opt.value}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => {
                  onUserInteract();
                  onHighlight(idx);
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onUserInteract();
                  onSelect(opt.value);
                }}
                className={`flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-sm sm:text-base font-bold transition-colors cursor-pointer ${
                  isHighlighted
                    ? "bg-[#00f2ff]/18 text-white"
                    : "text-white/80 hover:bg-white/5"
                }`}
                style={
                  isHighlighted
                    ? {
                        boxShadow: isDemoActive ? `inset 0 0 0 1px ${accentColor}` : undefined,
                      }
                    : undefined
                }
              >
                <span>{t(opt.labelKey)}</span>
                {isSelected && (
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: accentColor }}
                    aria-hidden="true"
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </span>
  );
}

interface RoleGoalSelectorProps {
  role: LandingRole;
  goal: LandingGoal;
  onRoleChange: (role: LandingRole) => void;
  onGoalChange: (goal: LandingGoal) => void;
  skipIntroDemo?: boolean;
}

export function RoleGoalSelector({
  role,
  goal,
  onRoleChange,
  onGoalChange,
  skipIntroDemo = false,
}: RoleGoalSelectorProps) {
  const { t } = useLanguage();
  const prefersReducedMotion = useReducedMotion();
  const baseId = useId();

  const [openMenu, setOpenMenu] = useState<"role" | "goal" | null>(null);
  const [roleHighlight, setRoleHighlight] = useState(0);
  const [goalHighlight, setGoalHighlight] = useState(0);
  const [demoRunning, setDemoRunning] = useState(false);

  const userInteractedRef = useRef(false);
  const demoPlayedRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  const clearDemoTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    setDemoRunning(false);
  }, []);

  const stopDemoOnInteraction = useCallback(() => {
    if (!userInteractedRef.current) {
      userInteractedRef.current = true;
      clearDemoTimers();
    }
  }, [clearDemoTimers]);

  // One-time intro simulation showing both dropdowns are interactive (starts after entrance choreography)
  useEffect(() => {
    if (skipIntroDemo || demoPlayedRef.current || userInteractedRef.current) return;

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (mq.matches) return;

    demoPlayedRef.current = true;
    const schedule = (ms: number, fn: () => void) => {
      const id = window.setTimeout(() => {
        if (!userInteractedRef.current) fn();
      }, ms);
      timersRef.current.push(id);
    };

    // Selector 1 demo
    schedule(1250, () => {
      setDemoRunning(true);
      setOpenMenu("role");
      setRoleHighlight(0);
    });
    schedule(1800, () => {
      setRoleHighlight(1);
    });
    schedule(2300, () => {
      onRoleChange("profesional");
    });
    schedule(2900, () => {
      setRoleHighlight(0);
    });
    schedule(3300, () => {
      onRoleChange("programador");
      setOpenMenu(null);
    });

    // Selector 2 demo
    schedule(3750, () => {
      setOpenMenu("goal");
      setGoalHighlight(0);
    });
    schedule(4300, () => {
      setGoalHighlight(1);
    });
    schedule(4800, () => {
      onGoalChange("monetizar");
    });
    schedule(5400, () => {
      setGoalHighlight(0);
    });
    schedule(5800, () => {
      onGoalChange("ayuda");
      setOpenMenu(null);
      setDemoRunning(false);
    });

    return () => clearDemoTimers();
  }, [skipIntroDemo, onRoleChange, onGoalChange, clearDemoTimers]);

  return (
    <div className="relative mx-auto max-w-4xl px-4 pt-16 sm:pt-24 pb-14 sm:pb-16 text-center">
      {/* Step 3 (0.20s): Main headline text */}
      <motion.h2
        data-clarity-label="interactive-role-goal-headline"
        initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: prefersReducedMotion ? 0 : 0.42,
          delay: prefersReducedMotion ? 0 : 0.2,
          ease: EASE_OUT,
        }}
        className="title-friendly text-2xl sm:text-3xl md:text-4xl lg:text-[2.65rem] font-extrabold leading-[1.45] sm:leading-[1.4] text-white"
      >
        <span>&ldquo;{t("landing.selector.prefix")} </span>
        <InlineSelect
          id={`${baseId}-role`}
          ariaLabel={t("landing.selector.roleAria")}
          value={role}
          options={ROLE_OPTIONS}
          isOpen={openMenu === "role"}
          highlightedIndex={roleHighlight}
          isDemoActive={demoRunning && openMenu === "role"}
          onToggle={() => {
            setRoleHighlight(ROLE_OPTIONS.findIndex((o) => o.value === role));
            setOpenMenu((prev) => (prev === "role" ? null : "role"));
          }}
          onSelect={(val) => {
            onRoleChange(val);
            setOpenMenu(null);
          }}
          onHighlight={setRoleHighlight}
          onClose={() => setOpenMenu((prev) => (prev === "role" ? null : prev))}
          onUserInteract={stopDemoOnInteraction}
          accentColor="#00f2ff"
          sticker="down"
          selectorDelay={0.3}
          stickerDelay={0.4}
        />
        <span>{t("landing.selector.middle")} </span>
        <InlineSelect
          id={`${baseId}-goal`}
          ariaLabel={t("landing.selector.goalAria")}
          value={goal}
          options={GOAL_OPTIONS}
          isOpen={openMenu === "goal"}
          highlightedIndex={goalHighlight}
          isDemoActive={demoRunning && openMenu === "goal"}
          onToggle={() => {
            setGoalHighlight(GOAL_OPTIONS.findIndex((o) => o.value === goal));
            setOpenMenu((prev) => (prev === "goal" ? null : "goal"));
          }}
          onSelect={(val) => {
            onGoalChange(val);
            setOpenMenu(null);
          }}
          onHighlight={setGoalHighlight}
          onClose={() => setOpenMenu((prev) => (prev === "goal" ? null : prev))}
          onUserInteract={stopDemoOnInteraction}
          accentColor="#00ff9d"
          sticker="diagonal"
          selectorDelay={0.34}
          stickerDelay={0.45}
        />
        <span>&rdquo;</span>
      </motion.h2>
    </div>
  );
}
