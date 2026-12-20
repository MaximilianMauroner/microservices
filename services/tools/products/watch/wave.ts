/** Only the top edge moves. The rest of the border is a smooth arc or rounded rectangle. */
export function voicePath(width: number, height: number, radius: number | "round", level: number): string {
  if (width <= 0 || height <= 0) return "";
  const center = width / 2;
  const round = radius === "round";
  const r = Math.min(round ? center : radius, center, height / 2);
  const spread = round ? 10 : Math.min(23, (center - r) / 2);
  const amplitude = (round ? 2.36 : 3) * Math.max(0, Math.min(1, level));
  const point = (s: number) => {
    const envelope = spread && Math.abs(s) < extent ? Math.exp(-((s / spread) ** 2)) : 0;
    const offset = amplitude * envelope * Math.cos(s * (round ? 0.79 : 0.54));
    const x = round ? center + (r + offset) * Math.sin(s / r) : center + s;
    const y = round ? r - (r + offset) * Math.cos(s / r) : -offset;
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  };
  const extent = round ? r * 1.4 : spread * 2;
  const steps = Math.ceil(extent * 2);
  let path = "M" + point(-extent);
  for (let i = 1; i <= steps; i++) path += "L" + point(-extent + (2 * extent * i) / steps);
  if (round) return path + `A${r} ${r} 0 1 1 ${point(-extent)}Z`;
  return path + `H${width-r}q${r} 0 ${r} ${r}V${height-r}q0 ${r} ${-r} ${r}H${r}q${-r} 0 ${-r} ${-r}V${r}Q0 0 ${r} 0Z`;
}
