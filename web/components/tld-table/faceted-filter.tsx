"use client";

import { CheckIcon, InfoIcon, PlusCircleIcon } from "@/components/icons";
import type { Column } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** `description`, when present, is offered as an info hover next to the option. */
export type FacetOption = { value: string; label: string; description?: string };

/**
 * Multi-select filter over one column, driven by TanStack's faceted row model.
 * Counts come from `getFacetedUniqueValues`, so they reflect the rows that
 * survive the *other* active filters — the number next to an option is what you
 * will actually get if you tick it.
 */
export function FacetedFilter<TData>({
  column,
  title,
  options,
}: {
  column?: Column<TData, unknown>;
  title: string;
  options: FacetOption[];
}) {
  const facets = column?.getFacetedUniqueValues();
  const selected = new Set((column?.getFilterValue() as string[]) ?? []);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="border-dashed">
          <PlusCircleIcon />
          {title}
          {selected.size > 0 && (
            <>
              <Separator orientation="vertical" className="mx-0.5 data-[orientation=vertical]:h-4" />
              {selected.size > 2 ? (
                <Badge variant="secondary" className="rounded-sm px-1 font-normal">
                  {selected.size} selected
                </Badge>
              ) : (
                options
                  .filter((o) => selected.has(o.value))
                  .map((o) => (
                    <Badge
                      variant="secondary"
                      key={o.value}
                      className="rounded-sm px-1 font-normal"
                    >
                      {o.label}
                    </Badge>
                  ))
              )}
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder={title} />
          <CommandList>
            <CommandEmpty>No matches.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const isSelected = selected.has(option.value);
                return (
                  <CommandItem
                    key={option.value}
                    onSelect={() => {
                      if (isSelected) selected.delete(option.value);
                      else selected.add(option.value);
                      const next = Array.from(selected);
                      // undefined, not [], so an empty selection clears the
                      // filter instead of matching nothing.
                      column?.setFilterValue(next.length ? next : undefined);
                    }}
                  >
                    <div
                      className={cn(
                        "flex size-4 items-center justify-center rounded-[4px] border",
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input",
                      )}
                    >
                      {isSelected && <CheckIcon className="size-3" />}
                    </div>
                    <span className="truncate">{option.label}</span>
                    {option.description && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          {/* A span, not the icon: CommandItem sets
                              `pointer-events-none` on its svgs, so the icon
                              itself would never see the hover. */}
                          <span
                            tabIndex={-1}
                            aria-label={`What "${option.label}" means`}
                            className="shrink-0 text-muted-foreground/70 hover:text-foreground"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <InfoIcon className="size-3.5" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-56">
                          {option.description}
                        </TooltipContent>
                      </Tooltip>
                    )}
                    {/* CommandShortcut, not a plain span: it also hides
                        CommandItem's built-in trailing check (redundant next to
                        our own checkbox). That check carries `ml-auto` too, and
                        flexbox splits free space evenly between auto margins —
                        two of them left the counts ragged instead of flush. */}
                    {facets?.get(option.value) != null && (
                      <CommandShortcut className="font-mono tracking-normal tabular-nums">
                        {facets.get(option.value)}
                      </CommandShortcut>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {selected.size > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    onSelect={() => column?.setFilterValue(undefined)}
                    className="justify-center text-center"
                  >
                    Clear
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
