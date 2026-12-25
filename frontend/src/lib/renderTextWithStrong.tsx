import type { ReactNode } from "react";

/**
 * Safely renders text containing `<strong>...</strong>` tags as React nodes
 * without using `dangerouslySetInnerHTML`. Any other HTML is rendered as literal text.
 */
export function renderTextWithStrong(text: string): ReactNode[] {
  return text.split(/<strong>([\s\S]*?)<\/strong>/gi).map((part, index) => {
    if (index % 2 === 1) {
      return <strong key={index}>{part}</strong>;
    }
    return part;
  });
}
