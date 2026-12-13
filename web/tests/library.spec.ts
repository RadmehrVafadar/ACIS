import { test, expect } from '@playwright/test';
import type { Catalog } from '../src/model';

test('a full studio lets a visitor read today’s brief and wait without allocating an IDE', async ({ page }, info) => {
  await page.clock.install({ time: new Date('2026-12-13T17:00:00Z') });
  const problem = {
    id: 'room-booking', title: 'Room Booking Conflicts', runtime: 'django', durationMinutes: 45,
    description: 'Fix the booking calendar.',
    prompt: '# Room Booking Conflicts\n\nInvestigate the conflicting meeting times.',
  };
  const catalog: Catalog = { problems: [problem], providers: [], attempts: [], availableWorkbenches: 0 };
  await page.route('**/api/catalog', route => route.fulfill({ json: catalog }));
  const launches: unknown[] = [];
  await page.route('**/api/attempts', route => {
    launches.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: 'Another learner took the last workspace.' } });
  });
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Studio full' })).toBeVisible();
  await page.getByRole('button', { name: 'Read brief' }).click();
  const dialog = page.getByRole('dialog', { name: problem.title });
  await expect(dialog).toContainText('Investigate the conflicting meeting times.');
  const prepare = dialog.getByRole('button', { name: 'Prepare workspace' });
  await expect(prepare).toBeDisabled();
  await page.screenshot({ path: info.outputPath('capacity.png') });
  catalog.availableWorkbenches = 1;
  delete catalog.problems[0].prompt;
  await page.clock.fastForward(11000);
  await expect(prepare).toBeEnabled();
  await expect(dialog).toContainText('Investigate the conflicting meeting times.');
  expect(launches).toEqual([]);
  await prepare.click();
  await expect(page.getByRole('alert')).toHaveText('Another learner took the last workspace.');
  expect(launches).toEqual([{ problemId: problem.id, seed: 'daily-2026-12-13' }]);
});

test('the daily challenge rotates at midnight UTC independently of filters', async ({ page }, info) => {
  await page.clock.install({ time: new Date('2026-12-13T23:59:30Z') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/catalog', async route => {
    const catalog = await (await route.fetch()).json();
    await route.fulfill({ json: { ...catalog, attempts: [] } });
  });
  await page.goto('/');
  const daily = page.getByRole('region', { name: 'The Daily' });
  const heading = daily.getByRole('heading');
  await expect(heading).toHaveText('Room Booking Conflicts');
  await page.getByRole('searchbox').fill('billing');
  await expect(page.locator('.exercise-tile')).toHaveCount(1);
  await expect(heading).toHaveText('Room Booking Conflicts');
  await page.getByRole('searchbox').clear();
  await page.getByRole('heading', { name: 'Practice library' }).click();
  for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 620]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('button', { name: 'Start challenge' })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath('library-' + width + '.png'), fullPage: width === 1440 });
  }
  await page.clock.fastForward(41000);
  await expect(heading).toHaveText('Ticket Queue Pagination');
});
