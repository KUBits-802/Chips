/** Shapes of the payment request API (see `apps/api/src/payment-requests.ts`). */
export type ShareStatus = "pending" | "paid" | "declined" | "expired" | "cancelled";

export type IncomingRequest = {
  id: string;
  requestId: string;
  from: string;
  amount: number;
  gameTag: string;
  createdAt: string;
  expiresAt: string;
};

export type MyRequest = {
  id: string;
  amount: number;
  gameTag: string;
  createdAt: string;
  expiresAt: string;
  shares: { id: string; payer: string; status: ShareStatus }[];
};
