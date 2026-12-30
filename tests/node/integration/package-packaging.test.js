import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

import { extractAssetPath } from '../helpers/asset-path.js';

const execFile = promisify(execFileCallback);
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

async function listRelativeFiles(rootPath, currentPath = rootPath) {
  const entries = await readdir(currentPath, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const entryPath = resolve(currentPath, entry.name);
    if (entry.isDirectory()) {
      return listRelativeFiles(rootPath, entryPath);
    }

    return [entryPath.slice(rootPath.length + 1).replaceAll('\\', '/')];
  }));

  return nested.flat();
}

async function createPackWorkspace(tempRoot) {
  const workspaceRoot = resolve(tempRoot, 'workspace');
  const rootNodeModulesPath = resolve(rootDir, 'node_modules');
  const workspaceNodeModulesPath = resolve(workspaceRoot, 'node_modules');

  await cp(rootDir, workspaceRoot, {
    filter: (sourcePath) => {
      const [topLevel, child] = relative(rootDir, sourcePath).split(sep, 2);
      if (topLevel === 'scripts' && child === 'landing-demo') return false;
      return !['.git', '.tmp', 'dist', 'node_modules', 'test-results'].includes(topLevel);
    },
    recursive: true,
  });
  await symlink(rootNodeModulesPath, workspaceNodeModulesPath, process.platform === 'win32' ? 'junction' : 'dir');

  return workspaceRoot;
}

async function packProject(tempRoot) {
  const packDir = resolve(tempRoot, 'pack');
  const unpackDir = resolve(tempRoot, 'unpack');
  const workspaceRoot = await createPackWorkspace(tempRoot);
  const npmCacheDir = resolve(tempRoot, 'npm-cache');
  const npmConfigDir = resolve(tempRoot, 'xdg-config');
  const npmHomeDir = resolve(tempRoot, 'home');
  const npmLogDir = resolve(tempRoot, 'npm-logs');
  const npmTempDir = resolve(tempRoot, 'npm-tmp');

  await mkdir(packDir, { recursive: true });
  await mkdir(unpackDir, { recursive: true });
  await mkdir(npmCacheDir, { recursive: true });
  await mkdir(npmConfigDir, { recursive: true });
  await mkdir(npmHomeDir, { recursive: true });
  await mkdir(npmLogDir, { recursive: true });
  await mkdir(npmTempDir, { recursive: true });

  const npmEnv = {
    ...process.env,
    HOME: npmHomeDir,
    USERPROFILE: npmHomeDir,
    XDG_CACHE_HOME: npmCacheDir,
    XDG_CONFIG_HOME: npmConfigDir,
    npm_config_cache: npmCacheDir,
    npm_config_logs_dir: npmLogDir,
    npm_config_loglevel: 'error',
    npm_config_tmp: npmTempDir,
    npm_config_update_notifier: 'false',
    npm_config_userconfig: resolve(npmHomeDir, '.npmrc'),
  };

  const { stdout } = await execFile('npm', ['pack', '--pack-destination', packDir, '--json', '--silent'], {
    cwd: workspaceRoot,
    env: npmEnv,
  });
  const packJsonMatch = stdout.match(/\[\s*\{[\s\S]*\]\s*$/);
  const [packResult] = JSON.parse(packJsonMatch?.[0] || '[]');
  const tarballPath = resolve(packDir, packResult.filename);

  await execFile('tar', ['-xzf', tarballPath, '-C', unpackDir]);

  return resolve(unpackDir, 'package');
}

describe('packed installation', () => {
  let tempRoot;
  let packageRoot;

  before(async () => {
    tempRoot = await mkdtemp(resolve(tmpdir(), 'collabmd-pack-'));
    packageRoot = await packProject(tempRoot);
  });

  after(async () => {
    if (tempRoot) await rm(tempRoot, { force: true, recursive: true });
  });

  test('npm pack includes built public assets and runtime helper scripts required by the packaged install', async () => {
    const packagedPaths = new Set(await listRelativeFiles(packageRoot));
    const indexHtml = await readFile(resolve(packageRoot, 'dist/client/index.html'), 'utf8');
    const excalidrawHtml = await readFile(resolve(packageRoot, 'dist/client/excalidraw-editor.html'), 'utf8');
    const mainAssetPath = extractAssetPath(indexHtml, /src="\.\/(assets\/[^"]+\.js)"/, 'main asset');
    const mainCssPath = extractAssetPath(indexHtml, /href="\.\/(assets\/[^"]+-[A-Za-z0-9_-]{8,}\.css)"/, 'main stylesheet');
    const excalidrawJsPath = extractAssetPath(excalidrawHtml, /src="\.\/(assets\/[^"]+\.js)"/, 'Excalidraw script');
    const excalidrawCssPath = extractAssetPath(
      excalidrawHtml,
      /href="\.\/(assets\/excalidrawEditor-[^"]+\.css)"/,
      'Excalidraw stylesheet',
    );

    assert.ok(packagedPaths.has('dist/client/index.html'));
    assert.ok(packagedPaths.has('dist/client/excalidraw-editor.html'));
    assert.ok(packagedPaths.has(`dist/client/${mainAssetPath}`));
    assert.ok(packagedPaths.has(`dist/client/${mainCssPath}`));
    assert.ok(packagedPaths.has(`dist/client/${excalidrawJsPath}`));
    assert.ok(packagedPaths.has(`dist/client/${excalidrawCssPath}`));
    // The preview and exported HTML now use CodeMirror's generated theme classes.
    const mainJs = await readFile(resolve(packageRoot, 'dist/client', mainAssetPath), 'utf8');
    // Match the public import, since the editor also preloads its shared implementation chunk.
    const highlightAsset = extractAssetPath(mainJs, /import\(\s*[`'"]\.\/(preview-code-highlighting-[\w-]+\.js)[`'"]/u, 'preview highlighter');
    const { PreviewCodeHighlighting } = await import(pathToFileURL(resolve(packageRoot, 'dist/client/assets', highlightAsset)));
    const { highlighter } = new PreviewCodeHighlighting();
    const dark = await highlighter.highlight('const x = 1;', 'js', 'dark');
    const light = await highlighter.highlight('const x = 1;', 'js', 'light');
    assert.match(dark, />const<\/span>/u);
    assert.match(light, />const<\/span>/u);
    assert.notEqual(dark, light);
    assert.ok(packagedPaths.has('docker-compose.yml'));
    assert.ok(packagedPaths.has('scripts/cloudflare-tunnel.mjs'));
    assert.ok(packagedPaths.has('scripts/local-compose.mjs'));
  });

  test('packed tarball can run the CLI help path and includes valid runtime helper scripts', async () => {
    const packagedCliPath = resolve(packageRoot, 'bin/collabmd.js');
    const dockerComposePath = resolve(packageRoot, 'docker-compose.yml');
    const localComposeScriptPath = resolve(packageRoot, 'scripts/local-compose.mjs');
    const cloudflareTunnelScriptPath = resolve(packageRoot, 'scripts/cloudflare-tunnel.mjs');

    await access(packagedCliPath);
    await access(dockerComposePath);
    await access(localComposeScriptPath);
    await access(cloudflareTunnelScriptPath);

    const helpResult = await execFile(process.execPath, [packagedCliPath, '--help'], {
      cwd: packageRoot,
    });

    assert.match(helpResult.stdout, /CollabMD/);
    assert.match(helpResult.stdout, /--local-plantuml/);

    await execFile(process.execPath, ['--check', packagedCliPath], {
      cwd: packageRoot,
    });
    await execFile(process.execPath, ['--check', localComposeScriptPath], {
      cwd: packageRoot,
    });
    await execFile(process.execPath, ['--check', cloudflareTunnelScriptPath], {
      cwd: packageRoot,
    });
  });
});

test('Dockerfile and README document ripgrep for global text search', async () => {
  const dockerfile = await readFile(resolve(rootDir, 'Dockerfile'), 'utf8');
  const installation = await readFile(resolve(rootDir, 'docs/installation.md'), 'utf8');
  const readme = await readFile(resolve(rootDir, 'README.md'), 'utf8');
  assert.match(dockerfile, /apk add --no-cache[^\n]*\bripgrep\b/u);
  assert.match(readme, /\bripgrep\b/u);
  assert.match(readme, /Global text search/i);
  assert.match(installation, /brew install ripgrep/u);
});
