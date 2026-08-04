import { DomainSearch } from "@/components/domain-search";
import { ALL_TLDS } from "@/lib/spelunk";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      {/* The wordmark and theme toggle that used to sit here now live in the
          shared SiteHeader, so both routes get them. */}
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
