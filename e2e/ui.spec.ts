import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { holdProcessing, installTauriStub, pickNextFiles, releaseProcessing } from './tauri-stub';

const TOOLS = [
  { name: 'Image to PDF', path: 'images' },
  { name: 'Merge', path: 'merge' },
  { name: 'Compress', path: 'compress' },
  { name: 'Security', path: 'security' },
  { name: 'Organise', path: 'organize' },
  { name: 'Split & extract', path: 'extract' },
  { name: 'Convert', path: 'convert' },
  { name: 'Metadata', path: 'metadata' },
  { name: 'Settings', path: 'settings' },
];

const SIZES = [
  { width: 768, height: 510 },
  { width: 1032, height: 725 },
  { width: 1440, height: 900 },
];

test.beforeEach(async ({ page }) => {
  await installTauriStub(page);
});

async function goto(page: Page, path: string): Promise<void> {
  await page.goto(`/#/${path}`);
  await page.waitForLoadState('networkidle');
  await waitForFonts(page);
}

async function waitForFonts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function addFile(page: Page, path: string): Promise<void> {
  await page.getByRole('button', { name: /choose files/i }).first().click();
  const file = path === 'images' ? 'scan.png' : 'report.pdf';
  await expect(page.getByText(file, { exact: false }).first()).toBeVisible({ timeout: 20_000 });
  if (path === 'images') {
    // The HEIC fixture from the decoder's test data is accepted too.
    await expect(page.getByText('photo.heic', { exact: false }).first()).toBeVisible();
  }
}

async function noOverlap(page: Page): Promise<void> {
  const overlaps = await page.evaluate(() => {
    const sidebar = document.querySelector('aside')?.getBoundingClientRect();
    const main = document.querySelector('main')?.getBoundingClientRect();
    return Boolean(sidebar && main && sidebar.right > main.left + 1);
  });
  expect(overlaps, 'sidebar and main panel should not overlap').toBe(false);
}

async function noHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main');
    if (!main) return 0;
    return main.scrollWidth - main.clientWidth;
  });
  expect(overflow, 'main panel should not scroll horizontally').toBeLessThanOrEqual(1);
}

async function expectAccessible(page: Page): Promise<void> {
  // Let the 150 ms enabled/disabled transition settle before axe measures
  // composited colours.
  await page.waitForTimeout(300);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  if (serious.length > 0) {
    console.log(JSON.stringify(serious.map((v) => ({
      id: v.id,
      help: v.help,
      nodes: v.nodes.map((node) => ({
        target: node.target.join(' '),
        html: node.html,
        summary: node.failureSummary,
      })).slice(0, 12),
    }))));
  }
  expect(
    serious.map((v) => `${v.id}: ${v.help}`),
    'serious or critical accessibility violations',
  ).toEqual([]);
}

for (const size of SIZES) {
  test(`layout fits ${size.width} by ${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    for (const view of [{ name: 'Dashboard', path: 'dashboard' }, ...TOOLS]) {
      await goto(page, view.path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (view.path !== 'settings') {
        await expect(page.getByRole('button', { name: /choose files/i }).first()).toBeVisible();
      }
      if (view.path !== 'dashboard' && view.path !== 'settings') {
        await expect(page.locator('.btn-action').first()).toBeVisible();
      }
      await noHorizontalOverflow(page);
      await noOverlap(page);
    }
  });
}

test('empty tool pages are accessible', async ({ page }) => {
  for (const view of [{ name: 'Dashboard', path: 'dashboard' }, ...TOOLS]) {
    await goto(page, view.path);
    await expectAccessible(page);
  }
});

test('each tool shows a loaded file and stays inside the panel', async ({ page }) => {
  for (const tool of TOOLS.filter((item) => item.path !== 'settings')) {
    await goto(page, tool.path);
    await addFile(page, tool.path);
    await noHorizontalOverflow(page);
    await expectAccessible(page);
  }
});

test('the dashboard routes a mixed selection and retains the unused image', async ({ page }) => {
  await goto(page, 'dashboard');
  await page.getByRole('button', { name: /choose files/i }).click();
  await expect(page.getByRole('heading', { name: 'Open in a tool' })).toBeVisible();
  await page.getByRole('button', { name: 'Merge (2)', exact: true }).click();
  await expect(page).toHaveURL(/#\/merge/);
  await expect(page.getByText('report.pdf', { exact: false }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByRole('button', { name: 'Image to PDF (1)' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Merge \(/ })).toHaveCount(0);
});

test('a single-file tool opens the chosen PDF and leaves the other PDF ready', async ({ page }) => {
  await goto(page, 'dashboard');
  await page.getByRole('button', { name: /choose files/i }).click();
  await page.getByLabel('PDF for single-file tools').selectOption('/fixtures/notes.pdf');
  await page.getByRole('button', { name: 'Split & extract (1)', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Split & extract' })).toBeVisible();
  await expect(page.getByText('notes.pdf', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Split PDF', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByRole('button', { name: 'Merge (1)', exact: true })).toBeVisible();
  await expect(page.getByText('report.pdf', { exact: true })).toBeVisible();
});

for (const tool of ['merge', 'compress', 'security', 'images']) {
  test(`long ${tool} lists scroll to the last file`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 510 });
    await goto(page, tool);
    const image = tool === 'images';
    const paths = Array.from({ length: 12 }, (_, index) => `/batch-${index}/${image ? 'scan.png' : 'report.pdf'}`);
    const lastName = image ? 'photo.heic' : 'notes.pdf';
    await pickNextFiles(page, [...paths, `/fixtures/${lastName}`]);
    await page.getByRole('button', { name: /choose files/i }).click();

    const lastFile = page.getByText(lastName, { exact: true });
    await expect(lastFile).toHaveCount(1);
    await expect(lastFile).not.toBeInViewport();
    await lastFile.scrollIntoViewIfNeeded();
    await expect(lastFile).toBeInViewport();
  });
}

test('Merge skips duplicates within and across selections', async ({ page }) => {
  await goto(page, 'merge');
  await pickNextFiles(page, ['/fixtures/report.pdf', '/fixtures/report.pdf', '/other/report.pdf']);
  await page.keyboard.press('Control+O');
  await expect(page.getByRole('heading', { name: 'Files to combine (2)' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText(/Duplicate skipped/);

  await page.getByRole('textbox', { name: 'Page range for report.pdf' }).first().fill('1-2');
  await pickNextFiles(page, ['/fixtures/report.pdf', '/other/report.pdf', '/fixtures/notes.pdf']);
  await page.getByRole('button', { name: 'Add PDFs' }).click();
  await expect(page.getByRole('heading', { name: 'Files to combine (3)' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText(/2 duplicate files skipped/);
  await expect(page.getByRole('textbox', { name: 'Page range for report.pdf' }).first()).toHaveValue('1-2');
});

test('invalid merge ranges block saving and the selected folder is used for the job', async ({ page }) => {
  await goto(page, 'merge');
  await page.keyboard.press('Control+O');
  await expect(page.getByText('Files to combine (1)')).toBeVisible();
  await pickNextFiles(page, ['/other/report.pdf']);
  await page.keyboard.press('Control+O');
  await expect(page.getByText('Files to combine (2)')).toBeVisible();

  const range = page.getByRole('textbox', { name: 'Page range for report.pdf' }).first();
  const merge = page.getByRole('button', { name: 'Merge PDFs', exact: true });
  await range.fill('1, typo, 2');
  await expect(page.getByText('“typo” is invalid.', { exact: false })).toBeVisible();
  await expect(merge).toBeDisabled();
  await range.fill('1-8');
  await expect(page.getByText('“1-8” is outside pages 1–4.')).toBeVisible();
  await range.fill('1-2');
  await expect(page.getByText(/2 of 4 pages/)).toBeVisible();
  await expect(merge).toBeEnabled();
  await expect(page.getByText('report and 1 more (merged).pdf', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Change for this job' }).click();
  await expect(page.getByText('Save to /output', { exact: false })).toBeVisible();
  await merge.click();
  await expect(page.getByText('Saved to /output', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open Quarterly Report/ })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /^Use another tool for Quarterly Report/ })).toBeVisible();
});

test('split and extract reject invalid page ranges', async ({ page }) => {
  await goto(page, 'extract');
  await addFile(page, 'extract');
  const range = page.getByRole('textbox', { name: 'Page ranges' });
  await range.fill('1, 9');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: 'Extract text' })).toBeDisabled();
  await range.fill('1-2');
  await expect(page.getByText('2 of 4 pages selected')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Extract text' })).toBeEnabled();
  await page.getByRole('button', { name: /^Several ranges/ }).click();
  const splitRanges = page.getByRole('textbox', { name: 'Ranges', exact: true });
  await splitRanges.fill('1-2, 4-8');
  await expect(splitRanges).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: 'Split at ranges' })).toBeDisabled();
  await splitRanges.fill('1-2, 4');
  await expect(page.getByRole('button', { name: 'Split at ranges' })).toBeEnabled();
});

test('Cancel stops a held job between files', async ({ page }) => {
  await goto(page, 'compress');
  await addFile(page, 'compress');
  await holdProcessing(page);
  await page.getByRole('button', { name: 'Compress', exact: true }).click();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Job stopped' })).toBeVisible({ timeout: 10_000 });
  await releaseProcessing(page);
});

test('a finished job reports what it saved', async ({ page }) => {
  await goto(page, 'images');
  await addFile(page, 'images');
  await page.getByRole('button', { name: /Create PDF/i }).click();
  await expect(page.getByRole('heading', { name: 'PDF created' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Scan and 1 more.pdf')).toBeVisible();
});

test('Ctrl+O adds and Ctrl+Enter runs on Merge', async ({ page }) => {
  await goto(page, 'merge');
  await page.keyboard.press('Control+O');
  await expect(page.getByText('report.pdf', { exact: false }).first()).toBeVisible();
  await pickNextFiles(page, ['/fixtures/notes.pdf']);
  await page.keyboard.press('Control+O');
  await expect(page.getByText('Files to combine (2)')).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('heading', { name: 'PDFs merged' })).toBeVisible({ timeout: 10_000 });
});

test('Organise pages can be dragged between grid tiles', async ({ page }) => {
  await goto(page, 'organize');
  await addFile(page, 'organize');
  const first = page.getByLabel('Page 1', { exact: true });
  const second = page.getByLabel('Page 2', { exact: true });
  await first.dragTo(second, {
    sourcePosition: { x: 12, y: 48 },
    targetPosition: { x: (await second.boundingBox())!.width - 12, y: 48 },
  });
  await expect(page.locator('app-page-grid [data-reorder-item] [tabindex="0"]'))
    .toHaveText([/p2/, /p1/, /p3/, /p4/]);
});

test('a page preview opens on double-click and closes with Escape', async ({ page }) => {
  await goto(page, 'organize');
  await addFile(page, 'organize');
  const tile = page.getByLabel('Page 1', { exact: true });
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await tile.dblclick();
  await expect(page.getByRole('dialog', { name: 'Page preview' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Page preview' })).toBeHidden();
  await expect(tile).toBeFocused();

  const preview = page.getByRole('button', { name: 'Preview page 1', exact: true });
  await preview.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Close preview' })).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement === document.body ||
    !!document.activeElement?.closest('dialog[open]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(preview).toBeFocused();
});

test('keyboard focus is visible on the drop zone', async ({ page }) => {
  await goto(page, 'images');
  const zone = page.getByRole('button', { name: /drag and drop images/i });
  await zone.focus();
  const outline = await zone.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(outline.style).not.toBe('none');
  expect(parseFloat(outline.width)).toBeGreaterThan(0);
});

test('every tool reaches its done screen', async ({ page }) => {
  const cases: {
    path: string;
    action: RegExp;
    title: string;
    prepare?: () => Promise<void>;
    repeat?: boolean;
  }[] = [
    { path: 'images', action: /Create PDF/i, title: 'PDF created' },
    { path: 'merge', action: /Merge PDFs/i, title: 'PDFs merged', repeat: true },
    { path: 'compress', action: /^Compress$/i, title: 'PDFs compressed' },
    {
      path: 'security',
      action: /^Protect$/i,
      title: 'PDFs protected',
      prepare: async () => {
        await page.getByLabel('Password to open').fill('secret');
        await page.getByLabel('Confirm password').fill('secret');
      },
    },
    { path: 'organize', action: /Save PDF/i, title: 'Pages organised' },
    { path: 'extract', action: /Extract text/i, title: 'Text extracted' },
    { path: 'convert', action: /Convert to Word/i, title: 'Word document ready' },
    { path: 'metadata', action: /Save metadata/i, title: 'Metadata saved' },
  ];

  for (const item of cases) {
    await goto(page, item.path);
    await addFile(page, item.path);
    if (item.repeat) {
      await pickNextFiles(page, ['/fixtures/notes.pdf']);
      await page.keyboard.press('Control+O');
      await expect(page.getByText('Files to combine (2)')).toBeVisible();
    }
    await item.prepare?.();
    await page.getByRole('button', { name: item.action }).first().click();
    await expect(page.getByRole('heading', { name: item.title })).toBeVisible({ timeout: 20_000 });
  }
});

test('Tab reaches the file area, options and primary action with visible focus', async ({ page }) => {
  await goto(page, 'images');
  await addFile(page, 'images');
  // Click a non-focusable heading so Tab starts from the top of the page
  // rather than the button that was clicked.
  await page.getByRole('heading', { level: 1 }).click();

  let sawFile = false;
  let sawOption = false;
  let sawAction = false;

  for (let i = 0; i < 80 && !sawAction; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element) return null;
      const style = getComputedStyle(element);
      const label = element.closest('label');
      return {
        text: `${element.innerText ?? ''} ${label?.innerText ?? ''} ${element.getAttribute('aria-label') ?? ''}`,
        tag: element.tagName,
        type: (element as HTMLInputElement).type ?? '',
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
      };
    });
    if (!info) break;

    if (/add images/i.test(info.text)) {
      sawFile = true;
      expect(info.outline).not.toBe('none');
      expect(info.width).toBeGreaterThan(0);
    }
    if (info.tag === 'SELECT' || (info.tag === 'INPUT' && ['radio', 'range', 'text'].includes(info.type))) {
      sawOption = true;
      expect(info.outline).not.toBe('none');
      expect(info.width).toBeGreaterThan(0);
    }
    if (/create pdf/i.test(info.text)) {
      sawAction = true;
      expect(info.outline).not.toBe('none');
      expect(info.width).toBeGreaterThan(0);
    }
  }

  expect(sawFile, 'add images in the tab order').toBe(true);
  expect(sawOption, 'options in the tab order').toBe(true);
  expect(sawAction, 'primary action in the tab order').toBe(true);
});

test('visual: dashboard and settings in both themes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-16T09:00:00Z'));
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'dark' : 'light' });
    await goto(page, 'dashboard');
    if (theme === 'dark') await setTheme(page, 'dark');
    await expect(page.getByText('Checking for updates…')).toBeHidden();
    await expect(page).toHaveScreenshot(`dashboard-${theme}.png`, { fullPage: false });

    await goto(page, 'settings');
    await expect(page.getByText('Checking for updates…')).toBeHidden();
    await expect(page).toHaveScreenshot(`settings-${theme}.png`, { fullPage: false });
  }
});

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((value) => {
    const raw = localStorage.getItem('pdf-toolbox.settings');
    const settings = raw ? JSON.parse(raw) : {};
    localStorage.setItem('pdf-toolbox.settings', JSON.stringify({ ...settings, theme: value }));
  }, theme);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await waitForFonts(page);
}
