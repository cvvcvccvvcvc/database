export function formatInteger(value: number | null): string {
  return value === null
    ? "Not available"
    : new Intl.NumberFormat("en-US").format(value);
}

export function formatCoordinate(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatLocus(
  chromosome: string,
  start1: number,
  end1?: number,
): string {
  const start = formatCoordinate(start1);
  return end1 === undefined
    ? `chr${chromosome}:${start}`
    : `chr${chromosome}:${start}-${formatCoordinate(end1)}`;
}
