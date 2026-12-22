"use client";

import { useState, useEffect, useCallback } from "react";
import { ragService } from "@/services/ragService";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";

interface CampaignPanelProps {
  ragId: string;
  accent: string;
}

export function CampaignPanel({ ragId, accent }: CampaignPanelProps) {
  const { t } = useLanguage();
  const [activeCampaign, setActiveCampaign] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [renewStartDate, setRenewStartDate] = useState("");
  const [renewEndDate, setRenewEndDate] = useState("");
  const [renewPrizePool, setRenewPrizePool] = useState(0);
  const [isRenewing, setIsRenewing] = useState(false);
  const [isSettling, setIsSettling] = useState(false);

  const fetchCampaign = useCallback(async () => {
    try {
      setLoading(true);
      const data = await ragService.getActiveCampaign(ragId);
      setActiveCampaign(data);
    } catch {
      // Silently ignore — campaign is optional
    } finally {
      setLoading(false);
    }
  }, [ragId]);

  useEffect(() => {
    fetchCampaign();
  }, [fetchCampaign]);

  const handleRenew = async () => {
    if (!renewStartDate || !renewEndDate || renewPrizePool <= 0) {
      toast.error("Error", { description: "Completa todos los campos con valores válidos." });
      return;
    }
    if (new Date(renewStartDate) >= new Date(renewEndDate)) {
      toast.error("Error", { description: "La fecha de fin debe ser posterior a la de inicio." });
      return;
    }
    setIsRenewing(true);
    try {
      await ragService.createCampaign(ragId, {
        startDate: renewStartDate,
        endDate: renewEndDate,
        prizePool: renewPrizePool,
      });
      toast.success("Éxito", { description: "Campaña de recompensas renovada." });
      fetchCampaign();
      setRenewStartDate("");
      setRenewEndDate("");
      setRenewPrizePool(0);
    } catch (err: any) {
      toast.error("Error", { description: err.message || "No se pudo renovar la campaña." });
    } finally {
      setIsRenewing(false);
    }
  };

  const handleSettle = async () => {
    if (!activeCampaign) return;
    setIsSettling(true);
    try {
      const res = await ragService.settleCampaign(activeCampaign.id);
      toast.success("Éxito", { description: `Campaña liquidada. Se distribuyeron ${res.distributed} créditos.` });
      fetchCampaign();
    } catch (err: any) {
      toast.error("Error", { description: err.message || "No se pudo liquidar la campaña." });
    } finally {
      setIsSettling(false);
    }
  };

  if (loading) {
    return <p className="mono text-[10px] text-white/50 mb-4 animate-pulse">{t("tabs.campaign.loadingCampaign")}</p>;
  }

  if (activeCampaign) {
    return (
      <div className="input-group mb-4 rounded-sm border border-[var(--accent-cyan)]/30 bg-black/40 p-4 max-w-xl">
        <h4 className="mono text-[10px] font-bold uppercase text-[var(--accent-cyan)] mb-2">{t("tabs.campaign.activeCampaign")}</h4>
        <div className="grid grid-cols-2 gap-2 text-[10px] text-white/70 mono">
          <div><strong>{t("tabs.campaign.start")}</strong> {new Date(activeCampaign.start_date).toLocaleString()}</div>
          <div><strong>{t("tabs.campaign.end")}</strong> {new Date(activeCampaign.end_date).toLocaleString()}</div>
          <div><strong>{t("tabs.campaign.totalPool")}</strong> {activeCampaign.prize_pool} Créditos</div>
          <div><strong>{t("tabs.campaign.lockedPool")}</strong> {activeCampaign.locked_pool} Créditos</div>
          <div className="col-span-2">
            <strong>{t("tabs.campaign.state")}</strong> <span className="uppercase text-[var(--accent-green)] font-bold">{activeCampaign.status}</span>
          </div>
        </div>
        <button
          onClick={handleSettle}
          disabled={isSettling}
          className="mt-3 mono rounded bg-[var(--accent-red)]/20 border border-[var(--accent-red)]/40 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-red)] transition-all hover:bg-[var(--accent-red)] hover:text-white disabled:opacity-50"
        >
          {isSettling ? t("tabs.campaign.settling") : t("tabs.campaign.settleCampaign")}
        </button>
      </div>
    );
  }

  return (
    <div className="input-group mb-4 rounded-sm border border-white/10 bg-black/40 p-4 max-w-xl">
      <h4 className="mono text-[10px] font-bold uppercase text-white/50 mb-2">{t("tabs.campaign.newCampaign")}</h4>
      <p className="mb-3 text-[9px] text-white/40 leading-relaxed">
        {t("tabs.campaign.noCampaigns")}
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
        <div>
          <label className="mb-1 block text-[9px] font-bold uppercase tracking-wider text-white/50">Inicio</label>
          <input
            type="datetime-local"
            value={renewStartDate}
            onChange={(e) => setRenewStartDate(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
          />
        </div>
        <div>
          <label className="mb-1 block text-[9px] font-bold uppercase tracking-wider text-white/50">Fin</label>
          <input
            type="datetime-local"
            value={renewEndDate}
            onChange={(e) => setRenewEndDate(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
          />
        </div>
        <div>
          <label className="mb-1 block text-[9px] font-bold uppercase tracking-wider text-white/50">{t("tabs.campaign.poolLabel")}</label>
          <input
            type="number"
            min="0"
            value={renewPrizePool || ""}
            onChange={(e) => setRenewPrizePool(Number(e.target.value))}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
            placeholder={t("tabs.campaign.poolPlaceholder")}
          />
        </div>
      </div>
      <button
        onClick={handleRenew}
        disabled={isRenewing}
        className="mono rounded bg-[var(--accent-cyan)] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-black transition-all hover:brightness-110 disabled:opacity-50"
      >
        {isRenewing ? t("tabs.campaign.starting") : t("tabs.campaign.initiateCampaign")}
      </button>
    </div>
  );
}
