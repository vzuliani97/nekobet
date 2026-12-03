import { expect, test } from '@playwright/test';
import { ADMIN, CASHIER, readBalance, signIn } from './support';

test.describe('Administrator: managing the network', () => {
  test('Given an administrator, when they credit a point of sale, then the cashier sees the new balance', async ({ browser }) => {
    const cashierPage = await (await browser.newContext()).newPage();
    await signIn(cashierPage, CASHIER);
    const before = await readBalance(cashierPage);

    const adminPage = await (await browser.newContext()).newPage();
    await signIn(adminPage, ADMIN);
    await expect(adminPage.getByRole('heading', { name: 'Puntos de venta' })).toBeVisible();
    const creditForm = adminPage.locator('form', { has: adminPage.getByRole('heading', { name: 'Acreditar saldo' }) });
    await creditForm.getByRole('combobox').selectOption({ label: 'Tienda Centro' });
    await creditForm.getByLabel('Valor (COP)').fill('15000');
    await creditForm.getByRole('button', { name: 'Acreditar' }).click();
    await expect(creditForm.locator('.alert')).toBeVisible();

    await cashierPage.reload();
    await expect.poll(() => readBalance(cashierPage)).toBe(before + 15000);
  });

  test('Given a cashier session, when it tries to open an admin endpoint, then the API refuses it', async ({ page, request }) => {
    await signIn(page, CASHIER);
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
    // The portal keeps the signed-in session (with its JWT) in sessionStorage.
    const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('paypoint.session') ?? '{}').token ?? '');
    expect(token).not.toBe('');

    const response = await request.get('/api/pos', { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status()).toBe(403);
  });
});
