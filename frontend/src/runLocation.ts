// Native GPS stream for the active run. Keeps delivering points while the
// screen is locked or the app is in background:
//  - iOS: background location updates ("location" background mode), "When in use" permission is enough
//  - Android: foreground service with an ongoing notification, no ACCESS_BACKGROUND_LOCATION needed
// Where background updates are not available (e.g. Expo Go) it falls back to
// foreground-only updates.
//
// Imported by app/_layout.tsx because the task has to be defined at startup.

import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

const TASK_NAME = 'runhub-active-run-location';
const START_ATTEMPTS = 5;
const RETRY_DELAY_MS = 400;

type LocationsHandler = (locations: Location.LocationObject[]) => void;
type Notification = { title: string; body: string };

let activeHandler: LocationsHandler | null = null;

if (Platform.OS !== 'web') {
  TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(TASK_NAME, async ({ data, error }) => {
    if (!activeHandler) {
      // No run on screen: the OS restarted a task left over from a killed app.
      await stopTask();
      return;
    }
    if (error) {
      console.warn('GPS task error', error.message);
      return;
    }
    if (data?.locations?.length) activeHandler(data.locations);
  });
}

// Start and stop run one at a time, so that leaving a run and quickly starting
// another cannot stop the new one.
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(operation);
  queue = result.catch(() => {});
  return result;
}

const stopTask = () => enqueue(async () => {
  if (activeHandler) return; // a new run has started meanwhile
  try {
    if (await Location.hasStartedLocationUpdatesAsync(TASK_NAME)) {
      await Location.stopLocationUpdatesAsync(TASK_NAME);
    }
  } catch (e) {
    console.warn('GPS task stop failed', e);
  }
});

/** Stops tracking left running by a previous launch (app killed during a run). */
export async function clearOrphanRunLocation() {
  if (Platform.OS === 'web') return;
  await stopTask();
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Starts the GPS stream. Location permission must already be granted. */
export async function startRunLocation(
  onLocations: LocationsHandler,
  notification: Notification,
): Promise<{ remove: () => void }> {
  const handler: LocationsHandler = (locations) => onLocations(locations);
  activeHandler = handler;

  let lastError: unknown;
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt++) {
    // Android refuses to start the service until the activity is resumed, which
    // can happen slightly after the permission dialog has been answered.
    if (attempt > 0) await wait(RETRY_DELAY_MS);
    if (Platform.OS === 'android' && AppState.currentState !== 'active') continue;
    try {
      await enqueue(() => Location.startLocationUpdatesAsync(TASK_NAME, {
        accuracy: Location.Accuracy.High,
        distanceInterval: 5,
        timeInterval: 2000,
        activityType: Location.ActivityType.Fitness,
        pausesUpdatesAutomatically: false,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
          notificationTitle: notification.title,
          notificationBody: notification.body,
          killServiceOnDestroy: true,
        },
      }));
      return {
        remove: () => {
          // A newer stream may have taken over: leave it alone.
          if (activeHandler !== handler) return;
          activeHandler = null;
          stopTask();
        },
      };
    } catch (e) {
      lastError = e;
    }
  }

  if (activeHandler === handler) activeHandler = null;
  console.warn('Background GPS unavailable, using foreground updates', lastError);
  return Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 2000 },
    (location) => onLocations([location]),
  );
}
