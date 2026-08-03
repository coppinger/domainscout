import { DomainSearch } from "@/components/domain-search";
import { ThemeToggle } from "@/components/theme-toggle";
import { ALL_TLDS } from "@/lib/domainscout";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-5 pt-5">
        <span className="text-muted-foreground font-mono text-xs tracking-tight">
          domainscout
        </span>
        <ThemeToggle />
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-5 pt-14 pb-20 sm:pt-20">
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          Is that name taken?
        </h1>
        <p className="text-muted-foreground mt-3 text-[15px] text-pretty">
          Type a name once and see which of {ALL_TLDS.length} extensions are still
          free, with the first-year price for each.
        </p>

        <div className="mt-8">
          <DomainSearch />
        </div>
      </main>

      <footer className="text-muted-foreground mx-auto w-full max-w-2xl px-5 pb-8 text-xs">
        Availability comes from the domain registries themselves. Prices are
        Porkbun&rsquo;s first-year registration rates and exclude renewal.
      </footer>
    </div>
  );
}
