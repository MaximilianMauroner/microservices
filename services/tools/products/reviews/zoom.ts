export type Size = Readonly<{ width: number; height: number }>;

/** A capture of a whole page. Phone screenshots are up to about 2.4 times as high as wide. */
export const isLongPage = ({ width, height }: Size) => height > 3 * width;
/** A long page of a desktop is not wider than this at first, so its lines stay easy to read. */
const LONG_PAGE_WIDTH = 900;

/** The width at which all of it is in sight. A small picture is not made larger. */
export const containedWidth = (size: Size, area: Size) => size.width * Math.min(1, area.width / size.width, area.height / size.height);

/** The width a picture starts with. A long page would be a thin line when all of it is in sight, so it fills the width and scrolls. */
export const startWidth = (size: Size, area: Size) => isLongPage(size) ? Math.min(size.width, area.width, LONG_PAGE_WIDTH) : containedWidth(size, area);

/** How far a double tap goes in. A desktop page or a wide strip goes to its own pixels, where its text has the size it was made for. */
export function readingZoom(size: Size, area: Size) {
  const own = size.width / startWidth(size, area);
  return size.width > size.height ? Math.min(8, Math.max(2, own)) : 2.5;
}

/** From all of it in sight to twice its own pixels. */
export function zoomLimits(size: Size, area: Size): readonly [least: number, most: number] {
  const start = startWidth(size, area);
  return [containedWidth(size, area) / start, Math.max(4, 2 * size.width / start)];
}
