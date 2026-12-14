/**
 * The one decision behind every "locked" panel in an experience.
 *
 * It names what the visitor actually needs to do, not what the page can't do:
 * a guest who has already unlocked the campaign is told to sign in (which claims
 * the unlock), not to unlock it again. Pure; no I/O. It never changes who may
 * see what; access is decided by `experience-access.ts`.
 */
export type GateSurface = "qa" | "posts" | "course" | "lesson";

export type GateState = "SIGN_IN_TO_CLAIM" | "QR_ALREADY_USED" | "NEEDS_SCAN";

export type GateInput = {
  isLoggedIn: boolean;
  hasUnlockedCampaign: boolean;
  hasRedeemedQrWarning: boolean;
  surface: GateSurface;
};

export type GateView = {
  state: GateState;
  title: string;
  description: string;
  showLogin: boolean;
  showSignup: boolean;
  /** A link back to the campaign (to scan/unlock) or the experience, shown when sign-in is not the next step. */
  showCampaignLink: boolean;
  /** A way out that keeps the visitor on public content. */
  showKeepBrowsing: boolean;
};

const ACTION: Record<GateSurface, string> = {
  qa: "ask a question",
  posts: "join the conversation",
  course: "open this course",
  lesson: "watch this lesson",
};

export function resolveExperienceGate(input: GateInput): GateView {
  const action = ACTION[input.surface];

  if (input.hasRedeemedQrWarning) {
    return {
      state: "QR_ALREADY_USED",
      title: "This QR code was already used",
      description:
        "You can keep browsing public content. This code can't unlock private access or earn points again.",
      showLogin: !input.isLoggedIn,
      showSignup: false,
      showCampaignLink: true,
      showKeepBrowsing: true,
    };
  }

  if (!input.isLoggedIn && input.hasUnlockedCampaign) {
    return {
      state: "SIGN_IN_TO_CLAIM",
      title: `You've unlocked this campaign. Sign in to ${action}.`,
      description:
        "Signing in claims your unlock and brings your progress and points to your account. You don't need to scan again.",
      showLogin: true,
      showSignup: true,
      showCampaignLink: false,
      showKeepBrowsing: true,
    };
  }

  return {
    state: "NEEDS_SCAN",
    title: `Unlock this campaign to ${action}`,
    description: input.isLoggedIn
      ? "Scan the QR code that came with the product, or open the campaign page, to unlock it."
      : "Scan the QR code that came with the product to unlock it, then sign in to keep your progress.",
    showLogin: !input.isLoggedIn,
    showSignup: !input.isLoggedIn,
    showCampaignLink: true,
    showKeepBrowsing: false,
  };
}
