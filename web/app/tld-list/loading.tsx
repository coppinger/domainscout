import { Skeleton } from "@/components/ui/skeleton";

/**
 * The route is dynamic (`connection()` in page.tsx) and its query is ~900KB, so
 * without a fallback a client-side navigation from "/" left the *previous* page
 * on screen for a couple of seconds with no sign anything had happened — the
 * click read as ignored. This file is the Suspense boundary that lets Next send
 * the shell immediately and stream the table in behind it.
 *
 * It deliberately mirrors page.tsx's geometry (same container, same 4-up stat
 * grid, same row height) so the real content lands in place instead of shoving
 * the layout around.
 */
export default function Loading() {
  return (
    <main className="mx-auto w-full max-w-[110rem] px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="rounded-lg border p-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-2 h-7 w-16" />
            <Skeleton className="mt-1.5 h-3 w-24" />
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-8 w-full sm:w-72" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-24" />
          <Skeleton className="ml-auto h-8 w-28" />
        </div>

        <div className="rounded-lg border">
          <div className="flex items-center gap-6 border-b px-4 py-3">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-14" />
            <Skeleton className="h-4 w-24" />
          </div>
          {/* One screenful. More would only animate below the fold. */}
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="flex items-center gap-6 border-b px-4 py-3 last:border-b-0">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-14" />
              <Skeleton className="h-4 w-40" />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
