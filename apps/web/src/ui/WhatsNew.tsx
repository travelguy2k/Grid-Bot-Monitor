import { useEffect, useState, type ReactNode } from 'react';
import { kvGet } from '../platform/db';
import { appVersion } from '../platform/native';
import { BottomSheet, Button } from './primitives';

/** The release notes in docs/releases, bundled into the app. */
const NOTES = import.meta.glob('../../../../docs/releases/v*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const SEEN_KEY = 'gridwatch.lastSeenVersion';

function parse(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function newer(a: number[], b: number[]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** Notes for versions after `seen`, up to and including `current`, newest first. */
export function notesSince(
  seen: string,
  current: string,
  notes = NOTES,
): { version: string; text: string }[] {
  const s = parse(seen);
  const c = parse(current);
  if (!s || !c) return [];
  return Object.entries(notes)
    .map(([path, text]) => ({ version: /(v[\d.]+)\.md$/.exec(path)?.[1] ?? '', text }))
    .filter((n) => {
      const v = parse(n.version);
      return v && newer(v, s) && !newer(v, c);
    })
    .sort((x, y) => (newer(parse(x.version)!, parse(y.version)!) ? -1 : 1));
}

/** Bold (**x**) inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={i} className="font-semibold text-text">
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    ),
  );
}

/** Just the "## New" / "## Fixes" sections of a release note. */
function NoteBody({ text }: { text: string }) {
  const lines = text.split('\n').filter((l) => /^(## |- )/.test(l.trim()));
  return (
    <>
      {lines.map((l, i) =>
        l.startsWith('## ') ? (
          <div key={i} className="label mt-3">
            {l.slice(3)}
          </div>
        ) : (
          <p key={i} className="mt-1.5 pl-3 text-[13px] leading-snug text-muted -indent-3">
            • {inline(l.trim().slice(2))}
          </p>
        ),
      )}
    </>
  );
}

/**
 * The first time the Android or Mac app opens after an update, says which version it now is and what
 * changed. Nothing is shown on a fresh install or in a browser.
 */
export function WhatsNew() {
  const [shown, setShown] = useState<{ version: string; notes: { version: string; text: string }[] } | null>(
    null,
  );
  useEffect(() => {
    void appVersion().then(async (v) => {
      if (!v || !parse(v)) return;
      const seen = localStorage.getItem(SEEN_KEY);
      localStorage.setItem(SEEN_KEY, v);
      if (seen === v) return;
      // Versions before this notice kept no record: if the app was already set up, it was an update.
      if (!seen && !(await kvGet('mode'))) return;
      const notes = seen ? notesSince(seen, v) : notesSince('v0.0.0', v).slice(0, 1);
      if (notes.length) setShown({ version: v, notes });
    });
  }, []);
  if (!shown) return null;
  return (
    <BottomSheet open onClose={() => setShown(null)} title={`Updated to ${shown.version}`} testId="whats-new">
      <div className="max-h-[60vh] overflow-y-auto">
        {shown.notes.map((n) => (
          <div key={n.version} className="mb-3">
            {shown.notes.length > 1 && <div className="text-[13px] font-medium">{n.version}</div>}
            <NoteBody text={n.text} />
          </div>
        ))}
      </div>
      <Button className="mt-3 w-full" onClick={() => setShown(null)}>
        Got it
      </Button>
    </BottomSheet>
  );
}
