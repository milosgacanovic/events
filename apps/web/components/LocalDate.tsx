"use client";

import { useEffect, useRef } from "react";

/**
 * A formatted date that is rendered on the server and again in the browser.
 *
 * Both sides format in the site language, but they use different copies of
 * the Unicode date data (Node's ICU vs the browser's), which could in theory
 * disagree. suppressHydrationWarning is only the safety net: React keeps the
 * server text instead of failing hydration. The difference is still reported:
 * after hydration the element is compared with what this browser would render
 * and, if they differ, gets data-date-mismatch and logs "[date-mismatch]",
 * which the hydration check (e2e/hydration.spec.ts) fails on.
 */
export function LocalDate({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rendered = el.textContent ?? "";
    if (rendered !== text) {
      el.setAttribute("data-date-mismatch", text);
      console.error(`[date-mismatch] server="${rendered}" client="${text}"`);
    }
    // Only the first render can differ from the server HTML.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span ref={ref} className={className} data-local-date="" suppressHydrationWarning>
      {text}
    </span>
  );
}
