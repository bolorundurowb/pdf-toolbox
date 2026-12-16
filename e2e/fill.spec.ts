import { expect, test, type Page } from '@playwright/test';
import { installTauriStub } from './tauri-stub';

interface FillExport {
  sourcePath: string;
  outputPath: string;
  editedPdf: number[] | null;
  placements: { page: number; transform: number[]; png: number[] }[];
}

function readExport(page: Page): Promise<FillExport | undefined> {
  return page.evaluate(() => (window as unknown as { __FILL_EXPORT__?: FillExport }).__FILL_EXPORT__);
}

test.beforeEach(async ({ page }) => {
  await installTauriStub(page, { fillForm: true });
});

test('the dashboard hands a selected PDF to Fill & Sign', async ({ page }) => {
  await page.goto('/#/dashboard');
  await page.getByRole('button', { name: /choose files/i }).click();
  await page.getByRole('button', { name: 'Fill & Sign (1)', exact: true }).click();
  await expect(page).toHaveURL(/#\/fill$/);
  await expect(page.getByText('report.pdf', { exact: true })).toBeVisible();
});

test('native form values survive Save a Copy and reopening', async ({ page }) => {
  await page.goto('/#/fill');
  await page.getByRole('button', { name: /choose files/i }).click();
  await page.getByRole('textbox', { name: 'Full name' }).fill('Renée Ade');
  await page.getByRole('checkbox', { name: 'Agreed' }).check();
  await page.getByRole('combobox', { name: 'Region' }).selectOption('South');

  const save = page.getByRole('button', { name: /save a copy/i });
  await page.evaluate(() => Object.assign(window, { __FILL_CANCEL_SAVE__: true }));
  await save.click();
  await expect(save).toBeEnabled();
  expect(await readExport(page)).toBeUndefined();

  await page.evaluate(() => Object.assign(window, { __FILL_CANCEL_SAVE__: false }));
  await save.click();
  await expect.poll(() => readExport(page)).toMatchObject({
    sourcePath: '/fixtures/fill-form.pdf', outputPath: '/output/filled.pdf', placements: [],
  });

  await page.evaluate(() => Object.assign(window, { __FILL_OPEN_SAVED__: true }));
  await page.getByRole('button', { name: /open (another )?pdf|change pdf/i }).click();
  await expect(page.getByText('filled.pdf', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Full name' })).toHaveValue('Renée Ade');
  await expect(page.getByRole('checkbox', { name: 'Agreed' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Region' })).toHaveValue('South');
});

test('a saved signature can be reused on a rotated page after navigating away', async ({ page }) => {
  await page.goto('/#/fill');
  await page.getByRole('button', { name: /choose files/i }).click();
  await page.getByRole('button', { name: 'Signature', exact: true }).click();
  await page.getByRole('button', { name: 'Import signature image' }).click();
  await page.getByRole('textbox', { name: 'Signature name' }).fill('Personal');
  await page.getByRole('button', { name: 'Save on this device' }).click();
  await expect(page.getByRole('button', { name: 'Use Personal' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Dashboard' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Fill & Sign' }).click();
  await page.getByRole('button', { name: /choose files/i }).click();
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByRole('button', { name: 'Signature', exact: true }).click();
  await page.getByRole('button', { name: 'Rename Personal' }).click();
  await page.getByRole('textbox', { name: 'Signature name' }).fill('Initials');
  await page.getByRole('button', { name: 'Save name' }).click();
  await page.getByRole('button', { name: 'Use Initials' }).click();
  await page.getByTestId('fill-page').click({ position: { x: 140, y: 110 } });
  await expect(page.getByRole('button', { name: 'Move Signature' })).toBeVisible();
  await page.getByRole('button', { name: /save a copy/i }).click();

  await expect.poll(async () => (await readExport(page))?.placements.length).toBe(1);
  const [placement] = (await readExport(page))!.placements;
  expect(placement.page).toBe(2);
  const [a, b, c, d, x, y] = placement.transform;
  expect(a).toBeCloseTo(0);
  expect(b).toBeGreaterThan(0);
  expect(c).toBeLessThan(0);
  expect(d).toBeCloseTo(0);
  expect(x + c).toBeGreaterThanOrEqual(40);
  expect(y + b).toBeLessThanOrEqual(800);
  expect(placement.png.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
});
