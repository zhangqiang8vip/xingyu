"use client";

import { useEffect } from "react";
import { installFocusTracker } from "./useModalFocus";

/**
 * Installs the focus-return tracker once at app boot, so the element that
 * opened a dialog is known even when the dialog itself is lazily loaded.
 * Renders nothing.
 */
export default function FocusReturnTracker() {
  useEffect(() => {
    installFocusTracker();
  }, []);
  return null;
}
