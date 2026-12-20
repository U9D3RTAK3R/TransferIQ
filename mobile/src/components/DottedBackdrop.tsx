import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import type { NeoBrutalPalette } from '../theme/tokens';

export function DottedBackdrop({ palette }: { palette: NeoBrutalPalette }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id="transferiq-dot-grid" width={18} height={18} patternUnits="userSpaceOnUse">
            <Circle cx={2} cy={2} r={1.25} fill={palette.dot} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#transferiq-dot-grid)" />
      </Svg>
    </View>
  );
}
