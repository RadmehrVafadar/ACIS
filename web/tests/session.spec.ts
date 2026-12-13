import { expect, test } from '@playwright/test';

const firebase = { apiKey: 'fixture', authDomain: 'acis.example.invalid', projectId: 'acis-test' };
const user = { email: 'learner@example.test' };
const signIn = 'Sign in with Google';

test('the signed-out gate recovers from a session outage and protects deep links', async ({ page }, info) => {
  let checks = 0;
  const privateRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/(catalog|attempts)/.test(request.url())) privateRequests.push(request.url());
  });
  await page.route('**/api/session', (route) => {
    if (++checks === 1) return route.fulfill({ status: 503, json: { error: 'Studio unavailable.' } });
    return route.fulfill({ json: { hosted: true, firebase, user: null } });
  });
  await page.goto('/?attempt=saved');
  await expect(page.getByRole('alert')).toHaveText('Studio unavailable.');
  await page.getByRole('button', { name: 'Retry connection' }).click();
  const button = page.getByRole('button', { name: signIn });
  await expect(button).toBeEnabled();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('heading', { name: 'AI Coding Interview Studio' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath('sign-in-' + width + '.png') });
  }
  await page.route('https://**/*', (route) => route.abort());
  await page.evaluate(() => { window.open = () => null; });
  await button.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(button).toBeEnabled();
  expect(privateRequests).toEqual([]);
});

test('an invited learner can retry sign-out and return to the sign-in gate', async ({ page }) => {
  let signedIn = true;
  let signOuts = 0;
  await page.route('**/api/session', (route) => {
    if (route.request().method() === 'DELETE') {
      if (++signOuts === 1) return route.fulfill({ status: 503, json: { error: 'Could not sign out.' } });
      signedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { hosted: true, firebase, user: signedIn ? user : null } });
  });
  await page.goto('/');
  const library = page.getByRole('heading', { name: 'Practice library' });
  await expect(library).toBeVisible();
  await page.getByRole('button', { name: 'Help and settings' }).click();
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(library).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText('Could not sign out.');
  await page.getByRole('button', { name: 'Retry sign-out' }).click();
  await expect(page.getByRole('button', { name: signIn })).toBeEnabled();
  expect(signOuts).toBe(2);
});

test('signing out closes the signed-in library in another tab', async ({ context, page }) => {
  let signedIn = true;
  await context.route('**/api/session', (route) => {
    if (route.request().method() === 'DELETE') {
      signedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { hosted: true, firebase, user: signedIn ? user : null } });
  });
  const other = await context.newPage();
  await Promise.all([page.goto('/'), other.goto('/')]);
  await expect(other.getByRole('heading', { name: 'Practice library' })).toBeVisible();
  await page.getByRole('button', { name: 'Help and settings' }).click();
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page.getByRole('button', { name: signIn })).toBeEnabled();
  await expect(other.getByRole('button', { name: signIn })).toBeEnabled({ timeout: 4000 });
});

for (const [status, message] of [[401, 'Session expired.'], [403, 'Invitation removed.']] as const) {
  test('a protected request returning ' + status + ' clears the signed-in library', async ({ page }) => {
    await page.route('**/api/session', (route) => route.fulfill({ json: { hosted: true, firebase, user } }));
    await page.route('**/api/attempts', (route) => route.fulfill({
      status, headers: { 'X-ACIS-Session': 'ended' }, json: { error: message },
    }));
    await page.goto('/');
    await page.locator('.exercise-tile').first().click();
    await expect(page.getByRole('alert')).toHaveText(message);
    await expect(page.getByRole('button', { name: signIn })).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Recent attempts' })).toHaveCount(0);
  });
}

test('the loopback library opens without a Google account', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible();
  await page.getByRole('button', { name: 'Help and settings' }).click();
  await expect(page.getByRole('button', { name: 'Test instructions' })).toBeVisible();
  await expect(page.getByRole('button', { name: /sign out/i })).toHaveCount(0);
});

test('a sleeping studio prepares the selected workspace in a separate window', async ({ context, page, request }, info) => {
  const { problems } = await (await request.get('/api/catalog')).json();
  let awake = false;
  let signedIn = false;
  const selections: string[] = [];
  await context.route('**/assets/google-identity-*.js', route => route.fulfill({
    contentType: 'application/javascript', body: "export default () => async () => 'learner';",
  }));
  await context.route('**/api/session', route => {
    if (route.request().method() === 'POST') {
      signedIn = true;
      return route.fulfill({ json: user });
    }
    return route.fulfill({ json: { hosted: true, firebase, user: signedIn ? user : null, offline: !awake, coldLibrary: true } });
  });
  await context.route('**/api/wake', route => {
    const { browse, problemId } = route.request().postDataJSON();
    if (browse) return route.fulfill({ json: { problems, email: user.email } });
    selections.push(problemId);
    return route.fulfill({ status: 202, json: { starting: true } });
  });
  await context.route('**/api/health', route => awake
    ? route.fulfill({ json: { app: 'acis' } })
    : route.fulfill({ status: 503, json: { error: 'Studio is asleep.' } }));
  await context.route('**/api/attempts', route => route.fulfill({ json: { id: 'invoice-attempt' } }));

  await page.goto('/');
  await page.getByRole('button', { name: signIn }).click();
  const popup = page.waitForEvent('popup', { timeout: 5000 });
  await page.getByRole('button', { name: /Invoice Reconciliation/ }).click();
  const workspace = await popup;
  await expect(workspace.getByRole('heading', { name: 'Preparing your workspace' })).toBeVisible();
  await expect(workspace.getByRole('button', { name: signIn })).toHaveCount(0);
  await expect.poll(() => selections).toEqual(['invoice-totals']);
  for (const width of [1440, 390]) {
    await workspace.setViewportSize({ width, height: 844 });
    await expect(workspace.getByRole('status')).toBeInViewport({ ratio: 1 });
    expect(await workspace.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await workspace.screenshot({ path: info.outputPath('workspace-opening-' + width + '.png') });
  }

  awake = true;
  await expect(workspace).toHaveURL(/\?attempt=invoice-attempt$/);
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Practice library' })).toBeVisible();
});
