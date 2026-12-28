// Config entry states that mean an integration is down, and how to say it.
export const ENTRY_FAILURES = {
  setup_retry: "Home Assistant is retrying setup.",
  setup_error: "Home Assistant reported a setup error.",
  migration_error: "Home Assistant reported a migration error.",
  failed_unload: "Home Assistant could not unload this entry.",
};
