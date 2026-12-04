// Who may use the tracker (clock in, breaks, tasks).
// Documents no longer lock anyone out: a new joiner can sign in, set their own password and clock in straight away, while HR uploads and
// verifies their documents in the background. The only lock left is the manual "Tracker access" switch: if HR switches it OFF for a person
// whose onboarding is already ACTIVE, that person is locked. During onboarding the flag is ignored.
export const trackerOpen = (u: { trackerAccessEnabled: boolean; onboardingStatus: unknown }): boolean =>
  u.trackerAccessEnabled || String(u.onboardingStatus) !== "ACTIVE";
