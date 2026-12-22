"use client";

import { useEffect } from "react";

const CLARITY_ID = process.env.NEXT_PUBLIC_CLARITY_ID;

declare global {
  interface Window {
    clarity?: (command: string, ...args: any[]) => void;
  }
}

/**
 * Fires a custom event in Microsoft Clarity.
 * Use descriptive event names to segment sessions in the Clarity dashboard.
 * For parametrized events, encode the value in the event name (e.g. "card_flip_prob-publicar_back").
 */
export function trackClarityEvent(action: string) {
  if (typeof window !== "undefined" && typeof window.clarity === "function") {
    window.clarity("event", action);
  }
}

/**
 * Sets a session-level custom tag in Clarity (persists for the entire session).
 * Use for stable metadata like user ID, tenant, A/B test group, or current language.
 * Avoid calling this per-event — it overwrites previous values for the same key.
 */
export function setClarityTag(key: string, value: string) {
  if (typeof window !== "undefined" && typeof window.clarity === "function") {
    window.clarity("set", key, value);
  }
}

export function ClarityTracker() {
  useEffect(() => {
    if (!CLARITY_ID || typeof window === "undefined") return;
    if (document.getElementById("clarity-script")) return;

    const script = document.createElement("script");
    script.id = "clarity-script";
    script.type = "text/javascript";
    script.async = true;
    script.innerHTML = `(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${CLARITY_ID}");`;

    document.head.appendChild(script);
  }, []);

  return null;
}
