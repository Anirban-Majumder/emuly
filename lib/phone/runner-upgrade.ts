type Deps = {
  /** Runs one setup of this phone at a time, over all server processes. */
  lease: <T>(id: string, work: () => Promise<T>) => Promise<T>;
  phone: (userId: number, id: string) => Promise<{ codespace_name: string } | null | undefined>;
  setup: (userId: number, codespaceName: string) => Promise<{ state: string }>;
  /** Drops what the server keeps about the features of this runner. */
  forget: (userId: number, id: string) => void;
  close: (userId: number, id: string, codespaceName: string) => void;
};

/** POST apps/update: installs this server's runner on the phone. Calls for one phone at the same time share one update. */
export function createRunnerUpgrade({ lease, phone, setup, forget, close }: Deps) {
  const running = new Map<string, Promise<{ status: string }>>();
  return async (userId: number, id: string) => {
    const key = `${userId}:${id}`;
    const current = running.get(key);
    if (current) return current;
    const work = lease(id, async () => {
      const found = await phone(userId, id);
      if (!found) throw new Error("Phone not found");
      // Also after a failure: setup can fail after it replaced the runner.
      const { state } = await setup(userId, found.codespace_name).finally(() => forget(userId, id));
      if (state === "failed") throw new Error("Phone setup failed. Try again.");
      if (state === "ready") close(userId, id, found.codespace_name);
      return { status: state };
    }).finally(() => running.delete(key));
    running.set(key, work);
    return work;
  };
}
