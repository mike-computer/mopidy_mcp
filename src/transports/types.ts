// Shared shape of a started transport.

export interface RunningTransport {
  close(): Promise<void>;
}
