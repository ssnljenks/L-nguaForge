import {getUnlockedAudioContext} from '../../services/ttsService';

/** The short tone the DLPT plays before a passage's second play. Silent pause where Web Audio is missing. */
export function playTone(): Promise<void> {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };
    try {
      const sharedCtx = getUnlockedAudioContext();
      const Ctx =
        (window as unknown as {AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext})
          .AudioContext ?? (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      const ctx = sharedCtx ?? (Ctx ? new Ctx() : null);
      if (!ctx) {
        setTimeout(finish, 600);
        return;
      }
      const ownsCtx = !sharedCtx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
      const done = () => {
        if (ownsCtx) void ctx.close().catch(() => undefined);
        setTimeout(finish, 400);
      };
      osc.onended = done;
      // Some browsers never fire `ended` on a suspended context.
      setTimeout(done, 900);
    } catch {
      setTimeout(finish, 600);
    }
  });
}
