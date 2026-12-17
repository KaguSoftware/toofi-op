// The Lilan brand: vector shapes taken from the identity file (TAQ Studio), filled with currentColor.
// Decorative; the product name beside them is the label. Peach on burgundy or burgundy on paper only.
import { BRAND_MARK, BRAND_WORDMARK, type BrandShape } from '../lib/brandShapes';

function Shape({ shape, base, className }: { shape: BrandShape; base: string; className?: string }) {
  return (
    <svg
      className={className ? `${base} ${className}` : base}
      viewBox={shape.viewBox}
      aria-hidden="true"
      focusable="false"
    >
      {shape.paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The Arabic logo, ليلان. */
export function BrandMark({ className }: { className?: string }) {
  return <Shape shape={BRAND_MARK} base="rop-mark" className={className} />;
}

/** The Latin wordmark, LILAN. */
export function BrandWordmark({ className }: { className?: string }) {
  return <Shape shape={BRAND_WORDMARK} base="rop-wordmark" className={className} />;
}
