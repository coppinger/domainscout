"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

/**
 * The one nav for the whole site. It sits in the root layout rather than in each
 * page so the two routes can't drift apart — and because the theme toggle used
 * to live only on the home page, which meant /tld-list had no way to switch.
 *
 * The two entries are the app's two genuinely separate data paths: "Check" is the
 * live availability cascade, "TLD list" is the Postgres registry table. Nothing
 * is shared between them but this header.
 */
const NAV = [
  { href: "/", label: "Check" },
  { href: "/tld-list", label: "TLD list" },
] as const;

export function SiteHeader() {
  const pathname = usePathname();

  return (
    <header className="border-b">
      {/* Matches the check page's inner container (max-w-2xl, px-5) exactly, so
          the nav sits flush with the search below it. The TLD table is far wider
          and runs out past this on its own. */}
      <div className="mx-auto flex w-full max-w-2xl items-center gap-4 px-5 py-2.5">
        <Link
          href="/"
          className="text-muted-foreground hover:text-foreground font-mono text-xs tracking-tight transition-colors"
        >
          spelunk
        </Link>

        <nav className="flex items-center gap-1">
          {NAV.map(({ href, label }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-accent text-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto">
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
