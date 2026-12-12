/**
 * An outcome's mark: an outline pentagon that fills from the middle as the
 * projects delivering it finish — green once the outcome is true, a dashed amber
 * outline when nothing delivers it. Used on the roadmap canvas (RoadmapFlow) and
 * in Plan › Projects › Outline.
 */

/** A regular pentagon, point up, of circumradius `r` about the origin. */
function ringPath(r: number): string {
  const pts = [0, 1, 2, 3, 4].map((i) => {
    const a = ((-90 + 72 * i) * Math.PI) / 180;
    return `${(r * Math.cos(a)).toFixed(3)} ${(r * Math.sin(a)).toFixed(3)}`;
  });
  return `M${pts.join('L')}Z`;
}

export function ORing({ frac, warn = false, size = 13 }: { frac: number; warn?: boolean; size?: number }) {
  const done = frac >= 1;
  return (
    <svg
      className={`px-cv-oring${warn ? ' px-cv-oring--warn' : ''}${done ? ' px-cv-oring--done' : ''}`}
      width={(size * 1.051).toFixed(2)}
      height={size}
      viewBox="-1.05 -1.1 2.1 2"
      aria-hidden="true"
    >
      <path className="px-cv-oring-o" d={ringPath(0.92)} />
      {frac > 0 && frac < 1 && <path className="px-cv-oring-in" d={ringPath(0.92 * frac)} />}
    </svg>
  );
}
