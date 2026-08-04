"use client";

import { useSyncExternalStore } from "react";
import { MoonIcon, SunIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

/**
 * Deliberately dependency-free: the inline script in layout.tsx has already
 * applied the theme by first paint, so this only keeps the class and
 * localStorage in step from here on.
 *
 * The <html> class is the source of truth, read through useSyncExternalStore —
 * so there's no effect writing state during render, and hydration is handled by
 * the server snapshot rather than a mounted flag.
 */

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

const isDark = () => document.documentElement.classList.contains("dark");

export function ThemeToggle() {
  // The server can't know the theme; it renders the light snapshot and React
  // swaps to the real value on hydration.
  const dark = useSyncExternalStore(subscribe, isDark, () => false);

  function toggle() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {
      // private mode — the toggle still works for this session
    }
    listeners.forEach((l) => l());
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="text-muted-foreground hover:text-foreground"
    >
      {dark ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
    </Button>
  );
}
