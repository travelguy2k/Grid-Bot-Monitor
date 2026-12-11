import iconUrl from '../assets/icon.svg';
import { useState } from 'react';
import { APP_NAME } from '@gridwatch/core';
import { engine } from '../engine/engine';
import { useStore } from '../engine/store';
import { saveProfile, unlock } from '../engine/vault';
import { deviceWord, isNative } from '../platform/native';
import { relayHealthy } from '../platform/transport';
import { Button, Card, Label } from '../ui/primitives';

type Step = 'welcome' | 'relay' | 'key';

export function Onboarding() {
  const changingKey = useStore(engine.store, (s) => s.changingKey);
  const [step, setStep] = useState<Step>(() =>
    engine.store.get().changingKey ? (isNative() ? 'key' : 'relay') : 'welcome',
  );
  const relayUrl = useStore(engine.store, (s) => s.settings.relayUrl);
  const [relayOk, setRelayOk] = useState<boolean | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [secret, setSecret] = useState('');
  const [label, setLabel] = useState('My Pionex');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  return (
    <div
      className="mx-auto flex min-h-full max-w-[480px] flex-col justify-center gap-4 px-4 py-8"
      data-testid="onboarding"
    >
      <div className="text-center">
        <img src={iconUrl} alt="" className="mx-auto h-14 w-14" />
        <h1 className="mt-3 text-[24px] font-semibold">{APP_NAME}</h1>
        <p className="mt-1 text-[14px] text-muted">
          Watch your Pionex grid bots and pause them fast when price runs.
        </p>
      </div>

      {step === 'welcome' && (
        <>
          <Card className="p-4">
            <Label>Try it first</Label>
            <p className="mt-1 text-[13px] text-muted">
              Demo mode runs two futures grids and one spot grid on simulated prices. No key, nothing sent
              anywhere.
            </p>
            <Button
              tone="accent"
              className="mt-3 w-full"
              onClick={() => void engine.startMock()}
              data-testid="start-demo"
            >
              Open the demo
            </Button>
          </Card>
          {import.meta.env.MODE === 'standalone' ? (
            <Card className="p-4">
              <Label>Use my Pionex account</Label>
              <p className="mt-1 text-[13px] text-muted">
                This double-click version is demo only. To use your real key, run the full web app with the
                personal relay (see README), or use the Android and Mac apps when they are ready.
              </p>
            </Card>
          ) : isNative() ? (
            <Card className="p-4">
              <Label>Use my Pionex account</Label>
              <p className="mt-1 text-[13px] text-muted">
                This app talks to Pionex directly from your {deviceWord()}. Your key is encrypted on this
                device and never sent anywhere else. A read-only key is enough to watch your bots.
              </p>
              <Button className="mt-3 w-full" onClick={() => setStep('key')} data-testid="connect-key">
                Connect a key
              </Button>
            </Card>
          ) : (
            <Card className="p-4">
              <Label>Use my Pionex account</Label>
              <p className="mt-1 text-[13px] text-muted">
                Pionex doesn&apos;t allow browser pages to call its API, so the web version needs the small
                personal relay running on this computer. The Android and Mac apps don&apos;t need it.
              </p>
              <Button className="mt-3 w-full" onClick={() => setStep('relay')}>
                Connect a key
              </Button>
            </Card>
          )}
        </>
      )}

      {step === 'relay' && (
        <Card className="space-y-3 p-4">
          <Label>1 · Start your personal relay</Label>
          <p className="text-[13px] text-muted">In the project folder, run:</p>
          <pre className="num overflow-x-auto rounded-xl bg-surface-2 p-3 text-[12px]">pnpm relay</pre>
          <p className="text-[12px] text-muted">
            It listens only on this computer ({relayUrl}), forwards only the read endpoints and the
            futures-grid pause/resume calls, and never sees your secret: requests are signed here first.
          </p>
          <Button
            onClick={async () => {
              setRelayOk(null);
              setRelayOk(await relayHealthy(relayUrl));
            }}
          >
            Check relay
          </Button>
          {relayOk === false && <p className="text-[13px] text-down">No relay found at {relayUrl}.</p>}
          {relayOk && <p className="text-[13px] text-up">Relay found.</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button tone="ghost" onClick={() => setStep('welcome')}>
              Back
            </Button>
            <Button tone="accent" disabled={!relayOk} onClick={() => setStep('key')}>
              Next
            </Button>
          </div>
        </Card>
      )}

      {step === 'key' && (
        <form
          className="card space-y-3 p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr(null);
            if (pass.length < 10) return setErr('Use a passphrase of at least 10 characters.');
            if (pass !== pass2) return setErr("The passphrases don't match.");
            setBusy(true);
            try {
              await saveProfile(label.trim() || 'Pionex', apiKey.trim(), secret.trim(), pass);
            } catch (x) {
              setErr((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Label>{changingKey ? 'Change API key' : '2 · Add a Pionex API key'}</Label>
          {changingKey && (
            <p className="text-[12px] text-muted" data-testid="change-key-note">
              Paste the new key and secret. Your settings stay as they are, and the old key is kept until you
              tap Save and connect.
            </p>
          )}
          <ul className="list-disc space-y-1 pl-5 text-[12px] text-muted">
            <li>Turn on Read. Add Bot trading only if you want pause/resume.</li>
            <li>Leave Withdraw and Trade off. The app can&apos;t check Withdraw for you.</li>
            <li>
              Bot trading also allows creating and closing bots; this app only ever sends pause and resume.
            </li>
          </ul>
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Name"
            aria-label="Account name"
            className="h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
          />
          <input
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="API key"
            aria-label="API key"
            autoComplete="off"
            spellCheck={false}
            className="num h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3 text-[13px]"
          />
          <input
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="API secret"
            aria-label="API secret"
            type="password"
            autoComplete="off"
            className="num h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3 text-[13px]"
          />
          <Label className="pt-2">3 · Choose a passphrase</Label>
          <p className="text-[12px] text-muted">
            The secret is encrypted on this device with a key made from this passphrase (Argon2id + AES-GCM).
            It can&apos;t be recovered if you forget it.
          </p>
          <input
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            type="password"
            autoComplete="new-password"
            placeholder="Passphrase"
            aria-label="Passphrase"
            className="h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
          />
          <input
            value={pass2}
            onChange={(e) => setPass2(e.target.value)}
            type="password"
            autoComplete="new-password"
            placeholder="Repeat passphrase"
            aria-label="Repeat passphrase"
            className="h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
          />
          {err && <p className="text-[13px] text-down">{err}</p>}
          <div className="grid grid-cols-2 gap-2">
            {changingKey ? (
              <Button tone="ghost" onClick={() => void engine.cancelChangeKey()}>
                Cancel
              </Button>
            ) : (
              <Button tone="ghost" onClick={() => setStep(isNative() ? 'welcome' : 'relay')}>
                Back
              </Button>
            )}
            <Button type="submit" tone="accent" disabled={busy || !apiKey || !secret}>
              {busy ? 'Encrypting…' : 'Save and connect'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function Lock() {
  const label = useStore(engine.store, (s) => s.profileLabel);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  return (
    <div className="mx-auto flex min-h-full max-w-[400px] flex-col justify-center px-4" data-testid="lock">
      <form
        className="card space-y-3 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await unlock(pass);
          setBusy(false);
          setErr(!ok);
          if (ok) setPass('');
        }}
      >
        <div className="text-center">
          <img src={iconUrl} alt="" className="mx-auto h-12 w-12" />
          <h1 className="mt-2 text-[18px] font-semibold">Locked</h1>
          <p className="text-[13px] text-muted">{label ?? 'Enter your passphrase to unlock your key.'}</p>
        </div>
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          aria-label="Passphrase"
          className="h-12 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
        />
        {err && <p className="text-[13px] text-down">Wrong passphrase.</p>}
        <Button type="submit" tone="accent" className="w-full" disabled={busy || !pass}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
        <button
          type="button"
          className="w-full py-2 text-[12px] text-muted"
          onClick={() => void engine.signOut()}
        >
          Use the demo instead
        </button>
      </form>
    </div>
  );
}
