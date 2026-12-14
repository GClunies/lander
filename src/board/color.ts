/** A color as red, green, and blue from 0 to 1. */
type Rgb = readonly [number, number, number];
/** A color in OKLab: the lightness from 0 to 1, and the axes a and b, whose angle is the hue. */
type Lab = readonly [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** The linear sRGB of a `#rrggbb` color. */
function linearOf(hex: string): Rgb {
  const channel = (at: number) => toLinear(Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  return [channel(1), channel(3), channel(5)];
}

function hexOf([r, g, b]: Rgb): string {
  const channel = (c: number) => Math.round(Math.min(1, Math.max(0, toGamma(c))) * 255).toString(16).padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** The OKLab form of a linear sRGB color, with the matrices of Björn Ottosson. */
function labOf([r, g, b]: Rgb): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function rgbOf([lightness, a, b]: Lab): Rgb {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);

/** The color with the lightness and the hue of `lab`, and with the most chroma that sRGB holds at that lightness. */
function fitted([lightness, a, b]: Lab): string {
  const at = (scale: number) => rgbOf([lightness, a * scale, b * scale]);
  if (inGamut(at(1))) return hexOf(at(1));
  let [low, high] = [0, 1];
  for (let step = 0; step < 16; step++) {
    const middle = (low + high) / 2;
    if (inGamut(at(middle))) low = middle;
    else high = middle;
  }
  return hexOf(at(low));
}

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

/** The WCAG contrast ratio of two `#rrggbb` colors, from 1 to 21. */
export function contrast(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = linearOf(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [x, y] = [luminance(first), luminance(second)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The color `t` of the way from `from` to `to` in OKLab, as `#rrggbb`. */
export function mix(from: string, to: string, t: number): string {
  const [a, b] = [labOf(linearOf(from)), labOf(linearOf(to))];
  return fitted([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]);
}

/** The color with its OKLab lightness `t` of the way to the lightness of `pole`, with its hue, and with its chroma where sRGB holds it. */
export function shade(color: string, pole: string, t: number): string {
  const [lightness, a, b] = labOf(linearOf(color));
  return fitted([lerp(lightness, labOf(linearOf(pole))[0], t), a, b]);
}
