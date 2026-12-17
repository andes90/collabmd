import { spawn } from 'node:child_process';
import { once } from 'node:events';

// Playwright builds in a private directory, independent of check's dist/client.
async function run(script) {
  const child = spawn(process.execPath, [process.env.npm_execpath, 'run', script], {
    stdio: 'inherit',
  });
  const [code, signal] = await once(child, 'exit');
  if (code !== 0) {
    console.error(`npm run ${script} failed (${signal ?? code})`);
    process.exitCode = 1;
  }
}

await Promise.all([run('check'), run('test:e2e')]);
