import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, expect, test } from 'vitest';

import { App } from '../src/App.tsx';

afterEach(cleanup);

test('sends people to the extension, and says that it never asks for secrets', () => {
  render(<App />);

  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
    'Your keys belong in the extension',
  );
  expect(screen.getByRole('note').textContent).toContain('never asks for a recovery phrase');
});

test('offers no control, because nothing works yet', () => {
  const { container } = render(<App />);

  expect(container.querySelectorAll('a, button, input, select, textarea, form')).toHaveLength(0);
});

test('has no accessibility problems that axe can find', async () => {
  const { container } = render(<App />);
  // This simulated browser cannot measure colours. packages/ui/test/contrast.test.ts does.
  const { violations } = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false } },
  });

  expect(violations).toEqual([]);
});
