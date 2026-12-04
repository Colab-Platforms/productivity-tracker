// Who may use the tracker (clock in, breaks, tasks, history, reports).
// A NEW employee is locked until HR approves their KYC (an Aadhaar OR PAN document, category IDENTITY): approving it switches trackerAccessEnabled on
// (see recomputeOnboarding). Every other document (photograph, degree, bank proof, resume, ...) is independent and never blocks the tracker.
// Existing employees were created with the flag ON and are unaffected. HR can still switch it off or on by hand.
export const trackerOpen = (u: { trackerAccessEnabled: boolean; onboardingStatus?: unknown }): boolean => u.trackerAccessEnabled === true;
