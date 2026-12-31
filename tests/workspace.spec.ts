import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('edits a sample project, approves the diff, and reopens a completed task', async ({ page, request }) => {
  if (!process.env.E2E_BASE_URL) {
    const headers = {
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document'
    };
    const homepage = await request.get('/', { headers });
    expect(homepage.status()).toBe(200);
    expect(homepage.headers()['content-type']).toContain('text/html');
    expect((await request.get('/api/projects', { headers })).status()).toBe(403);
    expect((await request.post('/api/session', { headers })).status()).toBe(403);
  }

  const useDocker = process.env.E2E_DOCKER === '1';
  const projectName = `Browser ledger ${randomUUID().slice(0, 8)}`;
  const output = page.getByRole('region', { name: 'Execution console' });
  const outputMarker = useDocker ? 'ok 2 - returns zero for an empty ledger' : 'PASS · returns zero';
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Ledger Toolkit' })).toBeVisible();
  await page.getByRole('button', { name: 'Demo walkthrough', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toContainText('Review and approve the diff');
  if (useDocker) await expect(page.getByRole('dialog')).toContainText('Verification runs the fixed sample suite in Docker.');
  await page.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Project name').fill(projectName);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: projectName })).toBeVisible();

  await page.getByRole('button', { name: 'README.md' }).first().click();
  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toBeVisible();
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('# Browser-tested ledger');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.locator('.revision')).toContainText('rev 2');

  await page.getByRole('button', { name: 'Run task' }).click();
  await expect(page.getByText('Needs review')).toBeVisible();
  await expect(page.locator('.diff-add')).toContainText('sum + amount, 0');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  await expect(output).toContainText(useDocker ? 'Docker tests' : 'Simulated checks');
  await expect(output).toContainText(outputMarker);
  if (useDocker) await expect(output).toContainText('# pass 2');
  await page.getByRole('button', { name: 'Timeline' }).click();
  await expect(page.locator('.console-body')).toContainText('Inspect repository');

  await page.reload();
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByLabel('Status').selectOption('COMPLETED');
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: projectName, exact: true }) });
  await row.getByRole('button', { name: 'Handle an empty ledger', exact: true }).click();
  await expect(page.locator('.diff-add')).toContainText('sum + amount, 0');
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  await expect(output).toContainText(outputMarker);
  expect(pageErrors).toEqual([]);
});
