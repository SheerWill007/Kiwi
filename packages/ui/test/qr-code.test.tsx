import { cleanup, render, screen } from '@testing-library/react';
import decodeQR from 'qr/decode.js';
import { afterEach, expect, test } from 'vitest';

import { QrCode } from '../src/index.ts';

afterEach(cleanup);

test('a camera reads exactly what the code is for', () => {
  const address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
  render(<QrCode text={address} label="The address as a QR code" />);
  const svg = screen.getByRole('img', { name: 'The address as a QR code' });

  // Draws what the page shows, with 8 pixels for each square, and reads it back.
  const size = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
  const pixels = size * 8;
  const data = new Uint8Array(pixels * pixels * 4).fill(255);
  const squares = svg.querySelector('path')?.getAttribute('d') ?? '';
  for (const [, x, y] of squares.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let row = 0; row < 8; row++) {
      for (let column = 0; column < 8; column++) {
        const at = ((Number(y) * 8 + row) * pixels + Number(x) * 8 + column) * 4;
        data.fill(0, at, at + 3);
      }
    }
  }
  expect(decodeQR({ width: pixels, height: pixels, data })).toBe(address);
});
