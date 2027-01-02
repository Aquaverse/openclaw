// Persisted run-history messages shared with the UI. Never grant retry authority from text.
export const cronModelTimeout = {
  unsafe:
    "Scheduled model request timed out (HTTP 504). Automatic replay skipped. Check completed actions before retrying.",
  exhausted:
    "Scheduled model request timed out again (HTTP 504) after one retry. Check run history before retrying.",
  deferred:
    "Scheduled model request timed out (HTTP 504). No immediate retry. Check run history before retrying.",
} as const;

export const CRON_WAKE_NOTICE = "; desktop wake detected during model request";
