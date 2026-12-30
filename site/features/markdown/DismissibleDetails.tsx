"use client";

import { useEffect } from "react";

const selector = "details[data-dismiss-outside][open]";

export default function DismissibleDetails() {
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>(selector).forEach((details) => {
        if (!details.contains(target)) details.open = false;
      });
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      document.querySelectorAll<HTMLDetailsElement>(selector).forEach((details) => {
        if (!details.open) return;
        details.open = false;
        details.querySelector<HTMLElement>("summary")?.focus({ preventScroll:true });
      });
    };
    const adjustPosition = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLDetailsElement) || !el.classList.contains("is-pop")) return;
      if (!el.open) {
        el.removeAttribute("data-drop");
        el.removeAttribute("data-align");
        return;
      }
      const menu = el.querySelector<HTMLElement>(":scope > .is-menu");
      if (!menu) return;
      el.removeAttribute("data-drop");
      el.removeAttribute("data-align");
      const rect = menu.getBoundingClientRect();
      const summaryRect = el.querySelector("summary")?.getBoundingClientRect();
      const spaceBelow = summaryRect ? window.innerHeight - summaryRect.bottom : 0;
      const spaceAbove = summaryRect ? summaryRect.top : 0;
      if (rect.bottom > window.innerHeight - 12 && spaceAbove > spaceBelow) {
        el.setAttribute("data-drop", "up");
      }
      if (rect.left < 10) {
        el.setAttribute("data-align", "left");
      }
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeWithEscape);
    document.addEventListener("toggle", adjustPosition, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeWithEscape);
      document.removeEventListener("toggle", adjustPosition, true);
    };
  }, []);

  return null;
}
