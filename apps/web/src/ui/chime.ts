let ctx: AudioContext | null = null;

/** A short two-note chime (three notes, lower, when urgent). Silent if audio isn't available. */
export function playChime(urgent: boolean): void {
  try {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === 'suspended') void ctx.resume();
    const notes = urgent ? [660, 520, 660] : [880, 1320];
    notes.forEach((f, i) => {
      const t = ctx!.currentTime + i * 0.16;
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      o.connect(g).connect(ctx!.destination);
      o.start(t);
      o.stop(t + 0.16);
    });
  } catch {
    // No audio: the banner still shows.
  }
}
