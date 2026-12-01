import {useCallback, useEffect, useRef, useState} from 'react';
import {playTone} from '../../shared/audioTone';

/**
 * Listening audio for a DLPT drill: in test conditions one press plays the passage `plays` times (a short tone before
 * each repeat, as on the DLPT5), then it is locked; plus the Practice-mode replay with transcript. State is keyed by
 * passage id so the play count survives moving between passages.
 */
export function useDrillAudio(plays = 2) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const replayAudioRef = useRef<HTMLAudioElement | null>(null);
  const [playCount, setPlayCount] = useState<Record<string, number>>({});
  const [playingId, setPlayingId] = useState<string | null>(null);
  /** 1-based play in progress (for "Playing (1 of 2)"). */
  const [playNumber, setPlayNumber] = useState(0);
  const [errorById, setErrorById] = useState<Record<string, boolean>>({});
  const [transcriptOpenById, setTranscriptOpenById] = useState<Record<string, boolean>>({});
  const [replayPlayingId, setReplayPlayingId] = useState<string | null>(null);
  /** Bumped by pause/reset so a tone that is still sounding doesn't start the next play. */
  const runRef = useRef(0);
  const countRef = useRef<Record<string, number>>({});

  // Stop audio cleanly on unmount.
  useEffect(
    () => () => {
      runRef.current += 1;
      audioRef.current?.pause();
      replayAudioRef.current?.pause();
    },
    []
  );

  /** Pauses both players (main and replay). */
  const pauseAll = useCallback(() => {
    runRef.current += 1;
    audioRef.current?.pause();
    replayAudioRef.current?.pause();
    setPlayingId(null);
    setReplayPlayingId(null);
  }, []);

  /** Pauses only the test-conditions player. */
  const pauseMain = useCallback(() => {
    runRef.current += 1;
    audioRef.current?.pause();
    setPlayingId(null);
  }, []);

  const startPlay = (id: string) => {
    if (!audioRef.current) return;
    setErrorById((prev) => ({...prev, [id]: false}));
    setPlayingId(id);
    setPlayNumber((countRef.current[id] ?? 0) + 1);
    audioRef.current.currentTime = 0;
    audioRef.current.play().catch(() => {
      setPlayingId(null);
      setErrorById((prev) => ({...prev, [id]: true}));
    });
  };

  /** One press: plays the passage until it has played `plays` times in all. */
  const playAll = (id: string) => {
    if ((countRef.current[id] ?? 0) >= plays || playingId === id) return;
    runRef.current += 1;
    startPlay(id);
  };

  const replayWithTranscript = (id: string) => {
    setTranscriptOpenById((prev) => ({...prev, [id]: true}));
    if (replayAudioRef.current) {
      replayAudioRef.current.currentTime = 0;
      setReplayPlayingId(id);
      replayAudioRef.current.play().catch(() => {
        setReplayPlayingId(null);
      });
    }
  };

  const reset = () => {
    runRef.current += 1;
    audioRef.current?.pause();
    replayAudioRef.current?.pause();
    countRef.current = {};
    setPlayCount({});
    setPlayingId(null);
    setPlayNumber(0);
    setErrorById({});
    setTranscriptOpenById({});
    setReplayPlayingId(null);
  };

  const onMainEnded = (id: string) => {
    const done = (countRef.current[id] ?? 0) + 1;
    countRef.current = {...countRef.current, [id]: done};
    setPlayCount(countRef.current);
    if (done >= plays) {
      setPlayingId(null);
      return;
    }
    // Tone, then the next play (unless paused or moved on meanwhile).
    const run = runRef.current;
    void playTone().then(() => {
      if (runRef.current === run) startPlay(id);
    });
  };

  return {
    audioRef,
    replayAudioRef,
    plays,
    playCount,
    playNumber,
    /** True once the passage has played all its plays. */
    finished: (id: string) => (playCount[id] ?? 0) >= plays,
    playingId,
    errorById,
    transcriptOpenById,
    replayPlayingId,
    pauseAll,
    pauseMain,
    playAll,
    replayWithTranscript,
    reset,
    onMainPlay: (id: string) => setPlayingId(id),
    onMainEnded,
    onMainError: (id: string) => {
      setPlayingId(null);
      setErrorById((prev) => ({...prev, [id]: true}));
    },
    onReplayStopped: () => setReplayPlayingId(null),
  };
}

export type DrillAudio = ReturnType<typeof useDrillAudio>;
