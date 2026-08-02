// One place that knows about haptics, so components never import expo-haptics
// directly and every buzz in the app means the same thing.
//
//   selection  choosing something (reaction, category, theme)
//   tap        navigation
//   success    finishing something (posted, 算了啦)
//   warning    something you might not have meant

import * as Haptics from 'expo-haptics';

function safely(run: () => Promise<void>): void {
  // Simulators and some Android devices have no haptics engine. A missing buzz
  // must never take a screen down with it.
  void run().catch(() => undefined);
}

export const hapticsBridge = {
  selection(): void {
    safely(() => Haptics.selectionAsync());
  },
  tap(): void {
    safely(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
  },
  success(): void {
    safely(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
  },
  warning(): void {
    safely(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
  },
};
