import { useEffect, useSyncExternalStore, type MouseEvent, type PointerEvent } from 'react';
import { engine } from '../engine/engine';
import { useStore } from '../engine/store';

/**
 * App-wide tips. A small ⓘ sits next to a label; tapping it shows the explanation in one panel
 * above the tab bar (so it works inside buttons and tight rows). Settings → "Show tips" hides
 * every ⓘ at once.
 */
type Current = { title: string; text: string } | null;
let current: Current = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showTip(title: string, text: string): void {
  current = current?.title === title ? null : { title, text };
  emit();
}
export function closeTip(): void {
  current = null;
  emit();
}
function useCurrent(): Current {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export function useTipsOn(): boolean {
  return useStore(engine.store, (s) => s.settings.showTips);
}

/** The ⓘ icon. Safe to place inside other buttons: it stops the tap from reaching them. */
export function Tip({ title, text, className = '' }: { title: string; text: string; className?: string }) {
  const on = useTipsOn();
  if (!on) return null;
  const stop = (e: MouseEvent | PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={`What is ${title}?`}
      title={text}
      data-testid="tip"
      className={`inline-flex h-[22px] w-[22px] shrink-0 cursor-help items-center justify-center rounded-full align-middle text-faint hover:text-text ${className}`}
      onPointerDown={stop}
      onPointerUp={stop}
      onClick={(e) => {
        stop(e);
        showTip(title, text);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          showTip(title, text);
        }
      }}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="8" cy="4.8" r="1" fill="currentColor" />
        <path d="M8 7v4.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/** The panel that shows the tapped tip. Mounted once in the app shell. */
export function TipLayer() {
  const cur = useCurrent();
  const on = useTipsOn();
  useEffect(() => {
    if (!cur) return;
    const t = window.setTimeout(closeTip, 15_000);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeTip();
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [cur]);
  if (!cur || !on) return null;
  return (
    <div className="fixed inset-x-0 bottom-[88px] z-50 mx-auto max-w-[480px] px-3" data-testid="tip-panel">
      <div
        role="dialog"
        aria-label={cur.title}
        className="rounded-2xl border border-border-strong bg-surface p-3 shadow-lg"
        onClick={closeTip}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold">{cur.title}</div>
            <div className="mt-0.5 text-[13px] leading-snug text-muted">{cur.text}</div>
          </div>
          <button
            aria-label="Close tip"
            className="h-8 w-8 shrink-0 rounded-full text-faint"
            onClick={closeTip}
          >
            ✕
          </button>
        </div>
        <button
          className="mt-1 text-[12px] text-accent"
          onClick={(e) => {
            e.stopPropagation();
            closeTip();
            void engine.updateSettings({ showTips: false });
          }}
        >
          Turn off tips
        </button>
      </div>
    </div>
  );
}
