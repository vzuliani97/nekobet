import { expect, test } from '@playwright/test';
import { CASHIER, readBalance, sell, signIn } from './support';

// Acceptance criteria of the cashier portal, written as Given / When / Then and checked in a real browser
// against the whole stack (React, nginx, NestJS API and PostgreSQL). The simulated carrier confirms every
// destination except those ending in "0000", which it rejects.

test.describe('Cashier: selling prepaid top-ups', () => {
  test('Given a cashier with valid credentials, when they sign in, then they see their point of sale and balance', async ({ page }) => {
    await signIn(page, CASHIER);

    await expect(page.getByText('Tienda Centro · Saldo disponible')).toBeVisible();
    expect(await readBalance(page)).toBeGreaterThanOrEqual(0);
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
  });

  test('Given a wrong password, when the cashier signs in, then access is denied and no session starts', async ({ page }) => {
    await signIn(page, CASHIER, 'not-the-password');

    await expect(page.locator('form .alert.error')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Salir' })).toHaveCount(0);
  });

  test('Given enough balance, when the cashier sells a top-up the carrier confirms, then the balance drops by its value and the sale shows as confirmed', async ({ page }) => {
    await signIn(page, CASHIER);
    const before = await readBalance(page);
    const destination = `300${Date.now().toString().slice(-7)}`.replace(/0000$/, '0001');

    await sell(page, 'Recarga MovilCo', 2000, destination);

    await expect(page.locator('.balance .amount')).not.toHaveText(String(before));
    await expect.poll(() => readBalance(page)).toBe(before - 2000);
    const row = page.getByRole('row', { name: new RegExp(destination) });
    await expect(row.getByText('Confirmada')).toBeVisible();
  });

  test('Given the carrier rejects the destination, when the cashier sells, then the sale fails and the money is refunded', async ({ page }) => {
    await signIn(page, CASHIER);
    const before = await readBalance(page);
    const destination = `31${Date.now().toString().slice(-4)}0000`;

    await sell(page, 'Recarga MovilCo', 3000, destination);

    const row = page.getByRole('row', { name: new RegExp(destination) });
    await expect(row.getByText('Fallida')).toBeVisible();
    await expect.poll(() => readBalance(page)).toBe(before);
  });
});
