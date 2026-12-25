/** A fault while drawing stays where it happened: the page or sheet says so and can be tried again, the rest goes on. */
import { Component, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { recordProblem } from '../lib/problems';
import { C } from '../theme';
import { Btn } from './controls';
import { Empty } from './layout';

interface Props {
  /** Named in the problem report. */
  where: string;
  children: ReactNode;
  /** A second way out besides trying again: back, or close. */
  leave?: { label: string; onPress: () => void };
  /** Fill the screen (a page), or only take the room it needs (a sheet). */
  fill?: boolean;
  /** Say nothing and be gone, after this. */
  quietly?: () => void;
}

export class Boundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    recordProblem(this.props.where, error);
    this.props.quietly?.();
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { leave, fill = true, quietly } = this.props;
    if (quietly) return null;
    return (
      <View style={fill ? s.page : s.sheet} testID="fault">
        <Empty
          title="This part of Prisms stumbled"
          text="Nothing you saved is lost."
          action={
            <View style={s.buttons}>
              <Btn title="Try again" kind="primary" onPress={() => this.setState({ failed: false })} testID="fault-retry" />
              {leave && <Btn title={leave.label} onPress={leave.onPress} testID="fault-leave" />}
            </View>
          }
        />
      </View>
    );
  }
}

const s = StyleSheet.create({
  page: { flex: 1, justifyContent: 'center', backgroundColor: C.bg, padding: 20 },
  sheet: { paddingHorizontal: 20, paddingVertical: 28 },
  buttons: { flexDirection: 'row', gap: 10 },
});
