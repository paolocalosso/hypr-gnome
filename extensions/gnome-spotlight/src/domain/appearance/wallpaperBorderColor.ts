export interface MonitorArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type Rgb = readonly [number, number, number];

const isRgb = (value: unknown): value is Rgb =>
  Array.isArray(value) &&
  value.length >= 3 &&
  value.slice(0, 3).every((channel) => typeof channel === "number" && Number.isFinite(channel));

const parseColors = (json: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const monitorKey = ({ x, y, width, height }: MonitorArea): string => `${width}x${height}@${x},${y}`;

const leftToRightIndex = (monitor: MonitorArea, monitors: readonly MonitorArea[]): number =>
  [...monitors]
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .findIndex((candidate) => monitorKey(candidate) === monitorKey(monitor));

const toCss = ([red, green, blue]: Rgb): string => {
  const channel = (value: number): number => Math.min(255, Math.max(0, Math.round(value)));
  return `rgb(${channel(red)}, ${channel(green)}, ${channel(blue)})`;
};

export const pickWallpaperBorderColor = (
  colorsJson: string,
  monitor: MonitorArea,
  monitors: readonly MonitorArea[],
): string | null => {
  const colors = parseColors(colorsJson);
  const byGeometry = colors[monitorKey(monitor)];
  if (isRgb(byGeometry)) return toCss(byGeometry);
  const byIndex = colors[`idx:${leftToRightIndex(monitor, monitors)}`];
  return isRgb(byIndex) ? toCss(byIndex) : null;
};
