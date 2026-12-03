import { expect, Page } from '@playwright/test';

export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'paypoint-demo';
export const CASHIER = 'cajero@paypoint.local';
export const ADMIN = 'admin@paypoint.local';

/** Opens the app as a visitor and signs in through the login form. */
export async function signIn(page: Page, email: string, password = DEMO_PASSWORD): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Ingresar', exact: true }).first().click();
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.locator('form').getByRole('button', { name: 'Ingresar' }).click();
}

/** Reads the cashier's available balance from the balance card, in whole pesos. */
export async function readBalance(page: Page): Promise<number> {
  const amount = page.locator('.balance .amount');
  await expect(amount).not.toHaveText('—');
  return Number((await amount.innerText()).replace(/\D/g, ''));
}

/** Sells a product from the "Nueva venta" form and waits for the result message. */
export async function sell(page: Page, product: string, amount: number, destination: string): Promise<void> {
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Nueva venta' }) });
  // The radio input is visually hidden behind its card, so the cashier clicks the card itself.
  await form.locator('label.product', { hasText: product }).click();
  await expect(form.getByRole('radio', { name: new RegExp(product) })).toBeChecked();
  await form.getByLabel('Valor (COP)').fill(String(amount));
  await form.getByLabel('Celular').fill(destination);
  await form.getByRole('button', { name: /^Vender/ }).click();
  await expect(form.locator('.alert')).toBeVisible();
}
