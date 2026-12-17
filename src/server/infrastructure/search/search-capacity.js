// All vaults share the same process and disk. Reserve a slot through diagram search.
const MAX_ACTIVE = 2;
const MAX_WAITING = 8;
const waiting = new Set();
let active = 0;

export async function withSearchCapacity(signal, run) {
  signal?.throwIfAborted();
  if (active < MAX_ACTIVE) {
    active++;
  } else {
    if (waiting.size >= MAX_WAITING) {
      throw Object.assign(new Error('Search is busy. Please try again.'), { statusCode: 429 });
    }
    const slot = Promise.withResolvers();
    const cancel = () => {
      if (waiting.delete(slot)) slot.reject(signal.reason);
    };
    waiting.add(slot);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await slot.promise;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  try {
    signal?.throwIfAborted();
    return await run();
  } finally {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next.resolve();
    } else {
      active--;
    }
  }
}
