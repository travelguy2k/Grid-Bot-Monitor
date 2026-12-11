import { useState, type ReactNode } from 'react';
import { useTipsOn } from './Tip';

/**
 * A small ⓘ next to a heading. Tap (or hover on desktop) to show what the options mean.
 * Tooltips that only appear on hover don't work on phones, so this one toggles on tap.
 */
export function InfoTip({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const on = useTipsOn();
  if (!on) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`What is ${title}?`}
        title={`What is ${title}?`}
        className="ml-1 inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full align-middle text-faint hover:text-text"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="4.8" r="0.9" fill="currentColor" />
          <path d="M8 7v4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div
          role="note"
          className="mt-1.5 basis-full rounded-xl border border-border-strong bg-surface px-3 py-2 text-[12px] leading-snug font-normal tracking-normal text-muted normal-case"
          data-testid="info-tip"
        >
          {children}
        </div>
      )}
    </>
  );
}

/** A heading row with an ⓘ that opens its explanation underneath. */
export function TipHeading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center">
      <span className="label">{label}</span>
      <InfoTip title={label}>{children}</InfoTip>
    </div>
  );
}
