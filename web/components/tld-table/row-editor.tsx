"use client";

import { useState, useTransition } from "react";

import { saveTldRecord } from "@/app/tld-list/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { TldRecord } from "@/lib/db";

/**
 * The only writable surface in the dashboard. Everything IANA and Porkbun supply
 * is shown here read-only, because the next `seed-tlds.mjs` run replaces it —
 * only `notes` and `tags` survive a re-seed, so only those two are editable.
 */
export function RowEditor({
  record,
  onOpenChange,
}: {
  record: TldRecord | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={record != null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Keyed on the TLD so opening a different row remounts the form with
            fresh initial state. The alternative — syncing props into state in an
            effect — cascades renders and is what React now warns about. */}
        {record && <EditorForm key={record.tld} record={record} onOpenChange={onOpenChange} />}
      </DialogContent>
    </Dialog>
  );
}

function EditorForm({
  record,
  onOpenChange,
}: {
  record: TldRecord;
  onOpenChange: (open: boolean) => void;
}) {
  const [notes, setNotes] = useState(record.notes ?? "");
  const [tags, setTags] = useState(record.tags.join(", "));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save() {
    startTransition(async () => {
      const result = await saveTldRecord(record.tld, { notes, tags });
      if (result.ok) onOpenChange(false);
      else setError(result.message);
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-mono">.{record.unicodeName ?? record.tld}</DialogTitle>
        <DialogDescription>
          {record.manager ?? "No registry on record"}
          {record.registrationDate && ` · delegated ${record.registrationDate}`}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="notes">Notes</Label>
          <Textarea
            id="notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Why this TLD matters, gotchas, registrar quirks…"
            rows={5}
            maxLength={2000}
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="tags">Tags</Label>
          <Input
            id="tags"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="shortlist, expensive, uk-only"
          />
          <p className="text-xs text-muted-foreground">
            Comma separated. These are yours — re-seeding never overwrites them.
          </p>
        </div>

        {record.autoTags.length > 0 && (
          <div className="grid gap-2">
            <Label>Derived tags</Label>
            <div className="flex flex-wrap gap-1">
              {record.autoTags.map((t) => (
                <Badge key={t} variant="outline" className="font-normal text-muted-foreground">
                  {t}
                </Badge>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Regenerated from IANA and Porkbun on every seed. Not editable.
            </p>
          </div>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        <Button onClick={save} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
