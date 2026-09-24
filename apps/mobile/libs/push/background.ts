// The background task a content-free wake push runs (§15.3).
//
// `expo-task-manager` requires the task to be defined at module scope of a file
// the bundle loads early, because a background launch runs the bundle and then
// looks the task up by name — a `defineTask` inside a component or an effect
// would not exist yet. The root layout imports this file for its side effect.
//
// Everything the task decides is `handleWake()` in `wake.ts`; this file only
// hands it the platform payload and tells iOS whether the wake produced data.

import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { wakeDependencies } from "./native";
import { handleWake } from "./wake";

export const PUSH_WAKE_TASK = "xrend.push.wake";

TaskManager.defineTask<Notifications.NotificationTaskPayload>(
  PUSH_WAKE_TASK,
  async ({ data, error }) => {
    if (error) return Notifications.BackgroundNotificationTaskResult.Failed;
    try {
      const outcome = await handleWake(data, wakeDependencies);
      if (outcome.kind === "sync_failed") {
        return Notifications.BackgroundNotificationTaskResult.Failed;
      }
      const newData =
        outcome.kind === "notified" ||
        (outcome.kind === "inbox_only" && outcome.inserted > 0);
      return newData
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    } catch {
      return Notifications.BackgroundNotificationTaskResult.Failed;
    }
  },
);

// Registering the task asks for nothing — no permission prompt, no token. A
// guest has it too, and every wake it could receive is dropped by `handleWake`.
if (Platform.OS !== "web") {
  void Notifications.registerTaskAsync(PUSH_WAKE_TASK).catch(() => undefined);
}
