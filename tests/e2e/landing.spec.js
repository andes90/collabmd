import { access, readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

const landingUrl = new URL('../../landing/index.html', import.meta.url).href;

test('landing demo plays for the advertised duration and matches its poster', async ({ page }) => {
  await page.goto(landingUrl);
  const video = page.locator('#demo video');
  const seconds = Number.parseInt(await page.locator('#demo .eyebrow').innerText(), 10);
  const poster = await video.evaluate(async (player) => {
    const image = new Image();
    image.src = player.poster;
    await image.decode();
    await player.play();
    return [image.naturalWidth, image.naturalHeight];
  });
  await expect.poll(() => video.evaluate((player) => player.currentTime)).toBeGreaterThan(0);
  const metadata = await video.evaluate((player) => [player.duration, player.videoWidth, player.videoHeight]);
  expect(metadata).toEqual([seconds, ...poster]);
});

test('landing entrance settles and respects reduced motion', async ({ page }) => {
  await page.addInitScript(() => {
    window.finishedEntrances = [];
    document.addEventListener('animationend', (event) => window.finishedEntrances.push(event.animationName));
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(landingUrl);
  const mark = await readFile(new URL('assets/brand/collabmd-mark.svg', landingUrl), 'utf8');
  const usesSharedMark = await page.locator('.nav-mark').evaluate((navMark, source) => {
    const sharedMark = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    return navMark.getAttribute('viewBox') === sharedMark.getAttribute('viewBox')
      && [...navMark.children].every((part, index) => part.isEqualNode(sharedMark.querySelectorAll('path')[index]))
      && navMark.children.length === sharedMark.querySelectorAll('path').length;
  }, mark);
  expect(usesSharedMark).toBe(true);
  await expect.poll(() => page.evaluate(() => window.finishedEntrances)).toEqual(expect.arrayContaining([
    'landing-page-back', 'landing-page-front', 'landing-enter', 'landing-preview-enter',
  ]));
  for (const selector of ['.hero-actions', '.hero-shot', '#install .section-head', '.install', '#docs .section-head', '.docs-list']) {
    await expect(page.locator(selector)).toHaveCSS('opacity', '1');
    await expect(page.locator(selector)).toHaveCSS('transform', 'none');
  }
  await expect(page.locator('#install .reveal, #docs .reveal')).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  const animations = await page.locator('.nav-mark > *, .hero-enter').evaluateAll((elements) => (
    elements.map((element) => getComputedStyle(element).animationName)
  ));
  expect(animations.every((name) => name === 'none')).toBe(true);
  await expect(page.locator('.hero-shot')).toHaveCSS('opacity', '1');
  await expect(page.locator('.hero-actions')).toHaveCSS('transform', 'none');
});

test('landing footer loads the wordmark for the preferred color scheme', async ({ page }) => {
  await page.goto(landingUrl);
  const logo = page.getByRole('contentinfo').getByRole('img', { name: 'CollabMD', exact: true });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    const wordmarkUrl = new URL(`assets/brand/collabmd-logo-${colorScheme}.svg`, landingUrl);
    await expect(logo).toHaveJSProperty('currentSrc', wordmarkUrl.href);
    await logo.evaluate((img) => img.decode());
  }
});

test('landing explains current workflows and links to maintained documentation', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(landingUrl);

  await expect(page).toHaveTitle('CollabMD | Work together. Keep your files.');
  await expect(page.locator('h1')).toHaveAccessibleName('Your Markdown folder. One shared workspace.');
  await expect(page.locator('.hero-actions a[href="#install"]')).toBeVisible();
  await expect(page.locator('.hero-actions .landing-button-primary')).toHaveAttribute('href', 'https://demo.collabmd.app/#file=README.md');
  for (const feature of ['Multiple vaults', 'Git review', 'Connect AI agents', 'Structurizr', 'DOCX', 'revocation']) {
    await expect(page.locator('#features')).toContainText(feature);
  }
  await expect(page.locator('#install')).toContainText('Requires Node.js 26');
  expect((await page.locator('.hero-sub').innerText()).trim().split(/\s+/).length).toBeLessThanOrEqual(20);

  const guides = await page.locator('.docs-list a').evaluateAll((links) => links.map((link) => link.href));
  expect(guides).toHaveLength(6);
  for (const href of guides) {
    const guidePath = new URL(href).pathname.replace('/andes90/collabmd/blob/master/', '');
    expect(guidePath).toMatch(/^docs\/[a-z-]+\.md$/);
    await access(new URL(`../../${guidePath}`, import.meta.url));
  }

  for (const id of ['features', 'demo', 'install', 'docs']) {
    await page.evaluate((sectionId) => {
      window.scrollTo({ top: document.getElementById(sectionId).offsetTop, behavior: 'instant' });
    }, id);
    await expect(page.locator(`.nav-links a[href="#${id}"]`)).toHaveAttribute('aria-current', 'location');
  }

  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const menuToggle = page.getByRole('button', { name: /navigation/ });
  await menuToggle.click();
  await expect(menuToggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(menuToggle).toBeFocused();
  await menuToggle.click();
  await page.locator('.nav-links').getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(/#docs$/);
  expect(pageErrors).toEqual([]);
});

test('keeps navigation reachable by keyboard on a short landscape screen', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 250 });
  await page.goto(landingUrl);
  const toggle = page.getByRole('button', { name: 'Open navigation' });
  await toggle.press('Enter');
  const links = page.getByRole('navigation', { name: 'Primary' });
  await expect(links.getByText('Features')).toBeFocused();
  for (const label of ['Demo', 'Install', 'Docs']) {
    await page.keyboard.press('Tab');
    await expect(links.getByText(label)).toBeFocused();
    await expect(links.getByText(label)).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Tab');
  await expect(links).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('landing theme override updates the workspace captures and footer', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(landingUrl);
  const toggle = page.getByRole('button', { name: 'Dark mode' });
  const example = page.locator('.hero-shot');
  await page.setViewportSize({ width: 1280, height: 900 });
  const background = await example.evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const theme of ['dark', 'light']) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', String(theme === 'dark'));
    await expect(page.locator('.footer-brand img')).toHaveJSProperty('currentSrc', new URL(`assets/brand/collabmd-logo-${theme}.svg`, landingUrl).href);
    const suffix = theme === 'dark' ? '-dark' : '';
    for (const [width, variant] of [[390, '640'], [1280, '1280']]) {
      await page.setViewportSize({ width, height: 900 });
      const hero = example.locator('img');
      const url = new URL(`assets/collabmd-hero${suffix}-${variant}.webp`, landingUrl);
      await expect(hero).toHaveJSProperty('currentSrc', url.href);
      await hero.evaluate((image) => image.decode());
    }
    for (const id of ['diagrams', 'git', 'agents']) {
      await page.locator('#tab-' + id).click();
      const capture = page.locator('#' + id + ' img');
      await expect(capture).toHaveJSProperty('currentSrc', new URL(`assets/${id}-${theme}.webp`, landingUrl).href);
      await capture.evaluate((image) => image.decode());
    }
    if (theme === 'dark') await expect(example).not.toHaveCSS('background-color', background);
    else await expect(example).toHaveCSS('background-color', background);
  }
});

test('workspace examples support vertical keyboard navigation independently of installation tabs', async ({ page }) => {
  await page.goto(landingUrl);
  await page.getByRole('tab', { name: 'Diagrams' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('tab', { name: 'Git review' })).toBeFocused();
  await expect(page.locator('#git').getByRole('img', { name: /diff replaces a password/ })).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.locator('#agents')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#diagrams')).toBeVisible();
  await expect(page.locator('#panel-npx')).toBeVisible();
});

test('installation tabs support keyboard navigation and copy the selected command', async ({ page }) => {
  await page.addInitScript(() => {
    window.copiedCommands = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => window.copiedCommands.push(text) },
    });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(landingUrl);
  await page.locator('#tab-npx').focus();
  await page.keyboard.press('End');
  await expect(page.locator('#tab-docker')).toBeFocused();
  await expect(page.locator('#tab-docker')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#panel-npx')).toBeHidden();
  await expect(page.locator('#panel-docker')).toBeVisible();
  expect(await page.locator('#panel-docker pre').innerText()).toContain('\\\n  -v');
  await page.locator('#panel-docker .copy-btn').click();
  await expect(page.locator('#panel-docker .copy-label')).toHaveText('Copied');
  expect(await page.evaluate(() => window.copiedCommands)).toEqual([
    'docker run --rm -p 127.0.0.1:1234:1234 -v "$PWD:/data" ghcr.io/andes90/collabmd:latest',
  ]);
  await page.locator('#tab-docker').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-npx')).toBeFocused();
  await expect(page.locator('#panel-npx')).toBeVisible();
});

test('landing keeps guides and installation commands available without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(landingUrl);
  await expect(page.locator('#hero-title')).toBeVisible();
  await expect(page.locator('.install-tabs')).toBeHidden();
  await expect(page.locator('.examples [role="tabpanel"]:visible')).toHaveCount(3);
  for (const command of await page.locator('.install-code pre').all()) {
    expect(await command.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  for (const method of ['npx', 'brew', 'docker']) {
    await expect(page.locator(`#panel-${method}`)).toBeVisible();
  }
  await expect(page.getByRole('navigation', { name: 'Documentation guides' })).toBeVisible();
  await context.close();
});
