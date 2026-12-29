import { expect, test } from './fixtures.js';

// Points at a part of the chart and gives the date of the tooltip there.
async function dateAt(page, chart, share) {
  const box = await page.locator(`${chart} .u-over`).boundingBox();

  await page.mouse.move(box.x + box.width * share, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width * share + 1, box.y + box.height / 2);

  return page.locator('.tip-date:visible').textContent();
}

async function drag(page, chart, from, to) {
  const box = await page.locator(`${chart} .u-over`).boundingBox();

  await page.mouse.move(box.x + box.width * from, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to, box.y + 40, { steps: 8 });
  await page.mouse.up();
}

async function expectZoomAndReset(page, chart) {
  const reset = page.locator('#zoom-reset');

  await page.locator(chart).scrollIntoViewIfNeeded();
  await expect(page.locator(`${chart} .u-over`)).toBeVisible();
  await expect(reset).toBeHidden();

  const before = await dateAt(page, chart, 0.1);

  await drag(page, chart, 0.5, 0.8);
  await expect(reset).toBeVisible();
  expect(await dateAt(page, chart, 0.1)).not.toBe(before);
  await reset.click();
  await expect(reset).toBeHidden();
  expect(await dateAt(page, chart, 0.1)).toBe(before);
}

test('a drag zooms the chart of a currency, and the button resets it', async ({ page }) => {
  await page.goto('/currency/eur/');
  await expectZoomAndReset(page, '#chart');
});

test('the tooltip has the flags of the pair, also after a change of the base', async ({ page }) => {
  await page.goto('/currency/eur/?base=IDR');
  await expect(page.locator('#chart .u-over')).toBeVisible();
  await dateAt(page, '#chart', 0.8);
  await expect(page.locator('.chart-tip')).toContainText('EUR/IDR');

  const sources = await page.locator('.chart-tip img').evaluateAll((images) => images.map((image) => image.src));

  expect(sources).toHaveLength(2);
  expect(sources[0]).toContain('flags/EU.svg');
  expect(sources[1]).toContain('flags/ID.svg');
});

test('the list of bases lines up with its field on both pages', async ({ page }) => {
  const edges = () =>
    page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();

      return { field: box('.base-filter .combo-anchor'), menu: box('.base-menu') };
    });

  for (const [path, side] of [
    ['/', 'left'],
    ['/currency/eur/', 'right'],
  ]) {
    await page.goto(path);
    await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
    await page.locator('#base').click();
    await expect(page.locator('.base-menu')).toBeVisible();
    await expect(async () => {
      const { field, menu } = await edges();

      expect(Math.abs(field[side] - menu[side])).toBeLessThanOrEqual(1);
    }).toPass();
  }
});

test('another base stays in the address, and the way back to the default restores the page', async ({ page }) => {
  await page.goto('/currency/idr/?base=EUR');
  await expect(page.locator('.chart-tip')).toBeAttached();
  await expect(page).toHaveURL('/currency/idr/?base=EUR');
  await page.goto('/currency/idr/');

  const value = page.locator('#latest-value');
  const builtIn = await value.textContent();

  await page.locator('#base').click();
  await page.locator('.base-menu').getByText('Euro', { exact: true }).click();
  await expect(page).toHaveURL('/currency/idr/?base=EUR');
  await expect(value).not.toHaveText(builtIn);
  await page.locator('.combo-clear').click();
  await expect(page).toHaveURL('/currency/idr/');
  await expect(value).toHaveText(builtIn);
});

test('the latest value stays when the history does not load', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort());
  await page.goto('/currency/idr/');
  await expect(page.locator('#chart-retry')).toBeVisible();
  await expect(page.locator('#latest-value')).toContainText(/\d/);
});
