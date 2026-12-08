export interface PollingLoop {
  /** Stops the loop; resolves after the tick in progress (if any) has finished. */
  stop(): Promise<void>;
}

/**
 * Runs `tick` now and then every `intervalMs`, or at once again while `tick` reports more work
 * (a full batch). A failed tick is reported and the loop goes on. Ticks never overlap.
 */
export function startPolling(
  tick: () => Promise<boolean>,
  intervalMs: number,
  onError: (error: unknown) => void,
): PollingLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void>;

  const run = async (): Promise<void> => {
    let moreWork = false;
    try {
      moreWork = await tick();
    } catch (error) {
      onError(error);
    }
    if (!stopped) {
      timer = setTimeout(
        () => {
          current = run();
        },
        moreWork ? 0 : intervalMs,
      );
    }
  };

  current = run();
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
