/** Knobs for demoing loading and error states. Adjustable from the dev console. */
export const mockConfig = {
  minLatency: 250,
  maxLatency: 900,
  /** 0–1 chance that a call marked `canFail` rejects. */
  failureRate: 0,
};

export class ServiceError extends Error {
  constructor(
    message: string,
    /** The API's HTTP status, when the error came from it. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `fn` after a realistic delay and returns a deep copy, so callers can
 * never mutate the in-memory mock database by accident.
 */
export async function simulate<T>(
  fn: () => T,
  options: { latency?: number; canFail?: boolean } = {},
): Promise<T> {
  const { minLatency, maxLatency, failureRate } = mockConfig;
  await wait(options.latency ?? minLatency + Math.random() * (maxLatency - minLatency));
  if (options.canFail && Math.random() < failureRate) {
    throw new ServiceError("Couldn't reach the mail server. Check your connection and try again.");
  }
  return structuredClone(fn());
}

if (typeof window !== "undefined") {
  (window as unknown as { clearboxMock: typeof mockConfig }).clearboxMock = mockConfig;
}
