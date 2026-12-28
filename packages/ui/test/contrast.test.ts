// @vitest-environment node
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

// WCAG 2.2 contrast: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function color(name: string): string {
  const value = new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(css)?.[1];
  if (value === undefined) throw new Error(`styles.css has no --color-${name}`);
  return value;
}

test('the formula matches the known extremes', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
});

test.each([
  ['chalk', 'ink'],
  ['chalk', 'panel'],
  ['moss', 'ink'],
  ['moss', 'panel'],
  ['kiwi', 'ink'],
  ['kiwi', 'panel'],
  ['amber', 'panel'],
])('%s text on %s meets WCAG AA', (text, background) => {
  expect(contrast(color(text), color(background))).toBeGreaterThanOrEqual(4.5);
});

test.each([
  ['ink', 'kiwi'],
  ['ink', 'chalk'],
  ['ink', 'amber'],
  ['chalk', 'line'],
])('%s text on a %s button meets WCAG AA', (text, background) => {
  expect(contrast(color(text), color(background))).toBeGreaterThanOrEqual(4.5);
});

test.each([
  ['edge', 'ink'],
  ['edge', 'panel'],
  ['kiwi', 'ink'],
])('a %s border can be seen on %s', (border, background) => {
  expect(contrast(color(border), color(background))).toBeGreaterThanOrEqual(3);
});
