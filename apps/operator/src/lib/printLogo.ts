// The Lilan logo for paper: an inline black SVG that a receipt or ticket page can
// carry under its CSP (no fetches, no scripts). Arabic pages get the Arabic logo,
// English pages the LILAN wordmark, as on screen.
import type { Locale } from '@rop/i18n';
import { BRAND_MARK, BRAND_WORDMARK } from './brandShapes';

/** `heightMm` is the printed height; the width follows the logo's proportions. */
export function printLogoSvg(locale: Locale, heightMm = 16): string {
  const shape = locale === 'ar' ? BRAND_MARK : BRAND_WORDMARK;
  const paths = shape.paths.map((d) => `<path d="${d}"/>`).join('');
  return `<svg class="logo" viewBox="${shape.viewBox}" style="height:${heightMm}mm" fill="black" aria-hidden="true">${paths}</svg>`;
}
