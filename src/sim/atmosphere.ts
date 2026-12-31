/** International Standard Atmosphere up to 20 km. Weather (step 2 on) can later replace the sea-level values. */
export interface Air { density: number; soundSpeed: number; theta: number; sigma: number }

export function atmosphere(altitude: number): Air {
  const h = Math.max(0, altitude);
  const T = h < 11000 ? 288.15 - 0.0065 * h : 216.65;
  const sigma = h < 11000
    ? (T / 288.15) ** 4.2559
    : 0.29708 * Math.exp(-(h - 11000) / 6341.6);
  return { density: 1.225 * sigma, soundSpeed: Math.sqrt(1.4 * 287.053 * T), theta: T / 288.15, sigma };
}
