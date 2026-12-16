/** Self-service recovery routes shown on the Support page before the contact option. */
export type SupportTopic = {
  id: string;
  title: string;
  steps: string[];
};

export const SUPPORT_TOPICS: readonly SupportTopic[] = [
  {
    id: "qr-already-used",
    title: "A QR code says it was already used",
    steps: [
      "Sign in with the account that scanned it first. That account keeps the unlock, and you can keep browsing from Home.",
      "A code can unlock one account. If a friend or another account scanned it, ask them or contact us with the code's batch name.",
      "Printed links keep working for people who already unlocked.",
    ],
  },
  {
    id: "link-store",
    title: "Linking your Shopify or Commerce7 store",
    steps: [
      "Shopify: install the SQRATCH app from your Shopify admin, then open Store in your SQRATCH brand dashboard to confirm it shows as connected.",
      "Commerce7: install SQRATCH from your Commerce7 account, finish the link on the confirmation page, then open Store in your SQRATCH brand dashboard.",
      "If a store shows as needing a reconnect, use the Reconnect button on the Store page instead of installing again.",
    ],
  },
  {
    id: "missing-orders",
    title: "Orders are missing or look wrong",
    steps: [
      "Open Orders and check the Store filter. A filter for another store hides orders.",
      "Shopify orders arrive automatically. For Commerce7, open Sync details and use Catch up orders to import recent orders.",
      "Commerce7 orders cannot be matched to a SQRATCH click yet, so they show as Attribution unavailable. That does not mean the sale was missed.",
    ],
  },
] as const;
