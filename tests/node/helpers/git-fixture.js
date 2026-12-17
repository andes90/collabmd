import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

// Register at file scope. Concurrent tests await the same setup, then mutate private copies.
export function gitFixture(prefix, initialize) {
  let template;
  let ready;
  after(async () => {
    if (template) await rm(template, { recursive: true, force: true });
  });

  async function build() {
    template = await mkdtemp(join(tmpdir(), prefix));
    await initialize(template);
  }

  return async (t) => {
    ready ??= build();
    await ready;
    const root = await mkdtemp(join(tmpdir(), prefix));
    t.after(() => rm(root, { recursive: true, force: true }));
    await cp(template, root, { recursive: true });
    return root;
  };
}
