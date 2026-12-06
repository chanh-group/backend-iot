export const drainPendingAcks = async (
  pending: Set<Promise<unknown>>,
  timeoutMs: number,
): Promise<boolean> => {
  if (pending.size === 0) {
    return true;
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const drained = await Promise.race([
    Promise.allSettled([...pending]).then(() => true),
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  if (timeout) {
    clearTimeout(timeout);
  }
  return drained;
};

// oxlint-disable-next-line one-var -- Shutdown helper is an exported boundary separate from ACK draining.
export const closeMqttBounded = async (
  close: (force: boolean, done: () => void) => void,
  timeoutMs: number,
): Promise<boolean> => {
  const waitForClose = (force: boolean) =>
    new Promise<boolean>((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        settled = true;
        resolve(false);
      }, timeoutMs);
      close(force, () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(true);
        }
      });
    });
  if (await waitForClose(false)) {
    return true;
  }
  await waitForClose(true);
  return false;
};
