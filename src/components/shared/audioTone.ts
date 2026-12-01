/** The short tone the DLPT plays before a passage's second play. Silent pause where Web Audio is missing. */
export function playTone(): Promise<void> {
  return new Promise((resolve) => {
    try {
      const Ctx =
        (window as unknown as {AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext})
          .AudioContext ?? (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (!Ctx) {
        setTimeout(resolve, 600);
        return;
      }
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
      const done = () => {
        void ctx.close().catch(() => undefined);
        setTimeout(resolve, 400);
      };
      osc.onended = done;
      // Some browsers never fire `ended` on a suspended context.
      setTimeout(done, 900);
    } catch {
      setTimeout(resolve, 600);
    }
  });
}
