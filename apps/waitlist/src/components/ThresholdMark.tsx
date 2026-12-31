export interface ThresholdMarkProps {
  size?: number;
  variant?: 'simple' | 'full';
  tone?: 'ink' | 'reversed';
  className?: string;
}

/**
 * Official Prisms Threshold mark matching docs/brand/README.md exact geometry.
 *viewBox="6 0 188 188", nested pentagons standing flush on floor y=170.
 */
export function ThresholdMark({
  size = 24,
  variant = 'simple',
  tone = 'ink',
  className,
}: ThresholdMarkProps) {
  const frameStroke = tone === 'reversed' ? '#FFFFFF' : '#0E1726';
  const doorFill = tone === 'reversed' ? '#4D82FF' : '#2F6BFF';
  const baseWeight = Math.min(24, Math.max(6, 280 / size));
  const strokeWidth = variant === 'simple' ? baseWeight * 1.1 : baseWeight;

  if (variant === 'full') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="6 0 188 188"
        aria-hidden="true"
        className={className}
      >
        <g
          fill="none"
          stroke={frameStroke}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        >
          <polygon points="100,18 179.9,76 149.4,170 50.6,170 20.1,76" />
          <polygon points="100,57.5 159.1,100.4 136.6,170 63.4,170 40.9,100.4" />
          <polygon points="100,97 138.4,124.9 123.7,170 76.3,170 61.6,124.9" />
          <polygon
            fill={doorFill}
            stroke={doorFill}
            points="100,136.6 117.6,149.3 110.9,170 89.1,170 82.4,149.3"
          />
        </g>
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="6 0 188 188"
      aria-hidden="true"
      className={className}
    >
      <g
        fill="none"
        stroke={frameStroke}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      >
        <polygon points="100,18 179.9,76 149.4,170 50.6,170 20.1,76" />
        <polygon points="100,78.8 147.9,113.6 129.6,170 70.4,170 52.1,113.6" />
        <polygon
          fill={doorFill}
          stroke={doorFill}
          points="100,124.4 124,141.8 114.8,170 85.2,170 76,141.8"
        />
      </g>
    </svg>
  );
}
