"use client";
import { useCreateRag } from "@/context/CreateRagContext";
import type { PricingModel } from "@/data/create-rag";

import { BadgeDollarSign, Unlock, Coins, Banknote } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import {
  StepHeader,
  StepFooter,
  Field,
  InputGroup,
  CyberInput,
} from "./FormPrimitives";


export function PricingStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function setPricing(p: PricingModel) {
    setForm((f) => ({ ...f, pricingModel: p }));
  }

  return (
    <>
      <StepHeader
        icon={BadgeDollarSign}
        title={t("create.pricing.title")}
        subtitle={t("create.pricing.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        {/* Pricing toggle */}
        <div className="flex flex-col gap-4 sm:flex-row">
          <PricingCard
            active={form.pricingModel === "free"}
            onClick={() => setPricing("free")}
            icon={Unlock}
            label={t("create.pricing.free")}
          />
          <PricingCard
            active={form.pricingModel === "paid"}
            onClick={() => setPricing("paid")}
            icon={Coins}
            label={t("create.pricing.paid")}
          />
        </div>

        {/* Pricing details (only when paid) */}
        {form.pricingModel === "paid" && (
          <Field label={t("create.pricing.priceLabel")} icon={Banknote}>
            <InputGroup className="flex items-center gap-3">
              <span className="mono text-lg font-bold text-[var(--accent-green)]">
                $
              </span>
              <CyberInput
                type="number"
                min="0"
                step="0.001"
                value={form.pricePerCall || ""}
                onChange={(v) =>
                  setForm((f) => ({
                    ...f,
                    pricePerCall: Number(v) || 0,
                  }))
                }
                placeholder="Ej: 0.05"
                mono
                className="text-lg font-bold text-[var(--accent-green)]"
              />
            </InputGroup>
            <span className="mono mt-2 block text-[9px] text-white/30">
              {t("create.pricing.priceHint")}
            </span>
          </Field>
        )}
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}

function PricingCard({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof Unlock;
  label: string;
}) {
  return (
    <div
      onClick={onClick}
      className={`input-group flex-1 cursor-pointer rounded-sm p-6 text-center transition-all ${
        active
          ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/5 shadow-[0_0_15px_rgba(0,242,255,0.1)]"
          : "opacity-60 hover:opacity-100"
      }`}
    >
      <Icon
        className={`mx-auto mb-2 h-6 w-6 ${
          active ? "text-[var(--accent-cyan)]" : "text-white/50"
        }`}
      />
      <span
        className={`text-sm font-bold uppercase tracking-widest ${
          active ? "text-white" : "text-white/50"
        }`}
      >
        {label}
      </span>
    </div>
  );
}
