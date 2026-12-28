import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, expect, test } from 'vitest';

import { App } from '../src/App.tsx';

afterEach(cleanup);

test('says that there is no wallet yet', () => {
  render(<App />);

  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('There is no wallet here yet');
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
