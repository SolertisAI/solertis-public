"use client";
import { useLanguage } from "@/context/LanguageContext";

interface PricingPanelProps {
  pricingModel: string;
  pricePerCall: number;
  isUpdatingPricing: boolean;
  onPricingModelChange: (model: string) => void;
  onPriceChange: (price: number) => void;
  onSave: () => void;
}

export function PricingPanel({
  pricingModel,
  pricePerCall,
  isUpdatingPricing,
  onPricingModelChange,
  onPriceChange,
  onSave,
}: PricingPanelProps) {
  const { t } = useLanguage();
  return (
    <div className="mb-6 border-b border-white/10 pb-6">
      <h3 className="mono mb-4 text-xs font-bold uppercase tracking-widest text-white/70">
        {t("tabs.dangerZone.pricing.title")}
      </h3>
      <div className="flex items-center gap-4 mb-4">
        <select
          value={pricingModel}
          onChange={(e) => onPricingModelChange(e.target.value)}
          className="mono rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs uppercase tracking-widest text-white outline-none focus:border-[var(--accent-cyan)]"
        >
          <option value="free">{t("tabs.dangerZone.pricing.free")}</option>
          <option value="paid">{t("tabs.dangerZone.pricing.paid")}</option>
        </select>
        {pricingModel === "paid" && (
          <div className="flex items-center gap-2">
            <span className="mono text-xs text-white/50">{t("tabs.dangerZone.pricing.pricePerCall")}</span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={pricePerCall}
              onChange={(e) => onPriceChange(Number(e.target.value))}
              className="mono w-24 rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
            />
          </div>
        )}
      </div>
      <button
        onClick={onSave}
        disabled={isUpdatingPricing}
        className="mono rounded bg-white/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
      >
        {isUpdatingPricing ? t("tabs.dangerZone.pricing.savingPrice") : t("tabs.dangerZone.pricing.updateMonetization")}
      </button>
    </div>
  );
}
