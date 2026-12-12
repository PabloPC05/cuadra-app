// Native segmented control (UISegmentedControl on iOS, its JS twin on Android/web).
// The package ships type declarations that React 19's JSX typings reject, so the
// props we use are declared once here and the component is cast to a function type.

import SegmentedControlBase from '@react-native-segmented-control/segmented-control';
import type { ComponentType } from 'react';
import type { NativeSyntheticEvent, TextStyle, ViewProps } from 'react-native';

export interface SegmentedChangeEvent {
  value: string;
  selectedSegmentIndex: number;
}

export interface SegmentedProps extends Omit<ViewProps, 'children'> {
  values: string[];
  selectedIndex: number;
  onChange?: (event: NativeSyntheticEvent<SegmentedChangeEvent>) => void;
  enabled?: boolean;
  backgroundColor?: string;
  tintColor?: string;
  appearance?: 'light' | 'dark';
  fontStyle?: Pick<TextStyle, 'color' | 'fontSize' | 'fontWeight'>;
  activeFontStyle?: Pick<TextStyle, 'color' | 'fontSize' | 'fontWeight'>;
}

export const Segmented = SegmentedControlBase as unknown as ComponentType<SegmentedProps>;
