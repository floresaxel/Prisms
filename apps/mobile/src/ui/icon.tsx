/** The web's icon set, drawn with react-native-svg (shapes: `icon-data.ts`, generated). */
import { memo } from 'react';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';

import { C } from '../theme';
import { ICONS, type IconName, type IconShape } from './icon-data';

export type { IconName };

const TAGS = { path: Path, circle: Circle, rect: Rect } as const;

export const Ic = memo(function Ic({
  name,
  size = 22,
  color = C.ink,
  weight = 1.8,
}: {
  name: IconName;
  size?: number;
  color?: string;
  weight?: number;
}) {
  const shapes: readonly IconShape[] = ICONS[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <G stroke={color} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round">
        {shapes.map(([tag, props], i) => {
          const Shape = TAGS[tag] as typeof Path;
          const tint: Record<string, string> = {};
          if (props['fill'] === 'currentColor') tint['fill'] = color;
          if (props['stroke'] === 'currentColor') tint['stroke'] = color;
          return <Shape key={i} {...(props as object)} {...tint} />;
        })}
      </G>
    </Svg>
  );
});
