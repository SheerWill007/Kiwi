import { cn } from './cn.ts';

const SIDE = 5;
const HEIGHTS = [6, 10, 14] as const;
const COLORS = ['text-kiwi', 'text-kiwi/45', 'text-chalk', 'text-edge', 'text-line'] as const;

/** Numbers that follow from a text, the same ones every time. They only decide what a pattern looks like. */
function dice(text: string): (sides: number) => number {
  let state = 2_166_136_261;
  for (const letter of text) state = Math.imul(state ^ (letter.codePointAt(0) ?? 0), 16_777_619);
  return (sides) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % sides;
  };
}

/**
 * A field of leaning blades for something that has no picture. The same text always gives the same pattern, so people
 * can tell their things apart. It proves nothing, and what it stands for is written next to it.
 */
export function ItemPattern({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  const roll = dice(text);
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={cn('shrink-0', className)}>
      {Array.from({ length: SIDE * SIDE }, (_, at) => {
        const height = HEIGHTS[roll(HEIGHTS.length)] ?? 10;
        const lean = height * 0.31;
        const left = 18 + (at % SIDE) * 16 - 2.5 - lean / 2;
        const bottom = 18 + Math.floor(at / SIDE) * 16 + height / 2;
        return (
          <path
            key={at}
            d={`M${left.toFixed(2)} ${String(bottom)}l${lean.toFixed(2)} ${String(-height)}h5l${(-lean).toFixed(2)} ${String(height)}z`}
            fill="currentColor"
            className={COLORS[roll(COLORS.length)] ?? 'text-edge'}
          />
        );
      })}
    </svg>
  );
}
