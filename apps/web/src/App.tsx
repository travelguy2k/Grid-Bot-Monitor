import { useEffect } from 'react';
import { TipLayer } from './ui/Tip';
import { engine, type Tab } from './engine/engine';
import { useStore } from './engine/store';
import { Alerts } from './screens/Alerts';
import { Bots } from './screens/Bots';
import { History } from './screens/History';
import { Lock, Onboarding } from './screens/Onboarding';
import { Overview } from './screens/Overview';
import { Settings } from './screens/Settings';
import { SheetHost } from './sheets/Sheets';
import { WhatsNew } from './ui/WhatsNew';

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'M3 12 L9 6 L13 10 L21 3 M3 21 H21' },
  { id: 'bots', label: 'Bots', icon: 'M4 7 H20 V19 H4 Z M9 3 V7 M15 3 V7 M8 12 H10 M14 12 H16' },
  { id: 'history', label: 'History', icon: 'M12 7 V12 L15 14 M3 12 A9 9 0 1 0 6 5.3 M3 4 V9 H8' },
  { id: 'alerts', label: 'Alerts', icon: 'M6 16 V11 A6 6 0 0 1 18 11 V16 L20 18 H4 Z M10 21 H14' },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'M12 9 A3 3 0 1 0 12.01 9 M4 12 H2 M22 12 H20 M12 4 V2 M12 22 V20 M6.3 6.3 L4.9 4.9 M19.1 19.1 L17.7 17.7 M6.3 17.7 L4.9 19.1 M19.1 4.9 L17.7 6.3',
  },
];

function TabBar() {
  const tab = useStore(engine.store, (s) => s.tab);
  const unread = useStore(engine.store, (s) =>
    s.tab === 'alerts' ? 0 : s.alerts.filter((a) => a.ts > s.alertsSeenAt).length,
  );
  return (
    <nav
      className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/90 backdrop-blur-md"
      aria-label="Main"
    >
      <div className="mx-auto flex max-w-[480px] md:max-w-[960px]">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => engine.setTab(t.id)}
            aria-current={tab === t.id ? 'page' : undefined}
            className={`relative flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${tab === t.id ? 'text-accent' : 'text-muted'}`}
            data-testid={`tab-${t.id}`}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d={t.icon} />
            </svg>
            {t.label}
            {t.id === 'alerts' && unread > 0 && (
              <span
                className="absolute top-2 right-[calc(50%-18px)] h-2 w-2 rounded-full bg-down"
                aria-label={`${unread} new alerts`}
              />
            )}
          </button>
        ))}
      </div>
    </nav>
  );
}

function ToastView() {
  const toast = useStore(engine.store, (s) => s.toast);
  if (!toast) return null;
  const color = { neutral: 'var(--text)', up: 'var(--up)', down: 'var(--down)', warn: 'var(--warn)' }[
    toast.tone
  ];
  return (
    <div
      className="fixed inset-x-0 bottom-[72px] z-50 flex justify-center px-4"
      role="status"
      aria-live="polite"
    >
      <div
        className="flex w-full max-w-[448px] items-center gap-3 rounded-2xl border border-border-strong bg-surface-2 px-4 py-3 shadow-2xl"
        data-testid="toast"
      >
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
        <span className="flex-1 text-[13px]">{toast.text}</span>
        {toast.action && (
          <button
            className="min-h-[40px] px-2 text-[13px] font-semibold text-accent"
            onClick={() => {
              const a = toast.action!;
              engine.dismissToast();
              engine.open(
                a.kind === 'edit_trigger'
                  ? { kind: 'trigger', botId: a.botId }
                  : { kind: 'pause', botId: a.botId },
              );
            }}
          >
            {toast.action.label}
          </button>
        )}
      </div>
    </div>
  );
}

const TITLES: Record<Tab, string> = {
  overview: 'Overview',
  bots: 'Bots',
  history: 'History',
  alerts: 'Alerts',
  settings: 'Settings',
};

export function App() {
  const phase = useStore(engine.store, (s) => s.phase);
  const tab = useStore(engine.store, (s) => s.tab);
  const mode = useStore(engine.store, (s) => s.mode);
  useEffect(() => {
    void engine.boot();
  }, []);
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab]);

  if (phase === 'loading')
    return <div className="flex h-full items-center justify-center text-muted">Loading…</div>;
  if (phase === 'onboarding') return <Onboarding />;
  if (phase === 'locked') return <Lock />;
  return (
    <>
      <header className="safe-top sticky top-0 z-30 border-b border-border bg-bg/85 backdrop-blur-md">
        <div
          className={`mx-auto flex h-12 max-w-[480px] items-center justify-between px-4 md:max-w-[960px] ${tab === 'overview' ? 'lg:max-w-none lg:px-6' : ''}`}
        >
          <h1 className="text-[17px] font-semibold">{TITLES[tab]}</h1>
          {mode === 'mock' && (
            <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
              Demo
            </span>
          )}
        </div>
      </header>
      {/* The Overview uses the whole width on big screens so many bots fit side by side. */}
      <main
        className={`mx-auto max-w-[480px] px-4 pt-3 pb-[96px] md:max-w-[960px] ${tab === 'overview' ? 'lg:max-w-none lg:px-6' : ''}`}
      >
        {tab === 'overview' && <Overview />}
        {tab === 'bots' && <Bots />}
        {tab === 'history' && <History />}
        {tab === 'alerts' && <Alerts />}
        {tab === 'settings' && <Settings />}
      </main>
      <TabBar />
      <ToastView />
      <TipLayer />
      <SheetHost />
      <WhatsNew />
    </>
  );
}
