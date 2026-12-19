import { z } from "zod";
import { CursorPaginationQuerySchema } from "./pagination.ts";

/**
 * Text-only MR <-> ASM direct messages (public.direct_messages, drizzle/0025). Online-only REST: an MR talks to the
 * ASM they report to, an ASM to the MRs they manage. A peer never carries email or phone.
 */
export const DIRECT_MESSAGE_MAX_LENGTH = 2000;

export const DirectMessagePeerSchema = z.strictObject({
  id: z.uuid(),
  full_name: z.string(),
  role: z.enum(["MR", "ASM"]),
});
export type DirectMessagePeer = z.infer<typeof DirectMessagePeerSchema>;

export const DirectMessageSchema = z.strictObject({
  id: z.uuid(),
  sender_id: z.uuid(),
  recipient_id: z.uuid(),
  body: z.string(),
  client_uuid: z.uuid().nullable(),
  read_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type DirectMessage = z.infer<typeof DirectMessageSchema>;

export const DirectMessageThreadSummarySchema = z.strictObject({
  peer: DirectMessagePeerSchema,
  last_message: z
    .strictObject({
      id: z.uuid(),
      sender_id: z.uuid(),
      body: z.string(),
      created_at: z.iso.datetime(),
      read_at: z.iso.datetime().nullable(),
    })
    .nullable(),
  unread_count: z.number().int().nonnegative(),
});
export type DirectMessageThreadSummary = z.infer<typeof DirectMessageThreadSummarySchema>;

export const DirectMessageThreadsResponseSchema = z.strictObject({
  items: z.array(DirectMessageThreadSummarySchema),
  total_unread_count: z.number().int().nonnegative(),
});
export type DirectMessageThreadsResponse = z.infer<typeof DirectMessageThreadsResponseSchema>;

export const DirectMessagePeerParamsSchema = z.strictObject({ peerId: z.uuid() });

export const DirectMessageListQuerySchema = CursorPaginationQuerySchema.omit({ search: true }).extend({
  cursor: z.uuid().optional(),
});
export type DirectMessageListQuery = z.output<typeof DirectMessageListQuerySchema>;

export const DirectMessageListResponseSchema = z.strictObject({
  peer: DirectMessagePeerSchema,
  items: z.array(DirectMessageSchema),
  next_cursor: z.uuid().nullable(),
});
export type DirectMessageListResponse = z.infer<typeof DirectMessageListResponseSchema>;

export const SendDirectMessageBodySchema = z.strictObject({
  body: z.string().trim().min(1).max(DIRECT_MESSAGE_MAX_LENGTH),
  client_uuid: z.uuid().optional(),
});
export type SendDirectMessageBody = z.output<typeof SendDirectMessageBodySchema>;

export const SendDirectMessageResponseSchema = z.strictObject({ message: DirectMessageSchema });
export type SendDirectMessageResponse = z.infer<typeof SendDirectMessageResponseSchema>;

export const MarkThreadReadRequestSchema = z.strictObject({});

export const MarkThreadReadResponseSchema = z.strictObject({
  updated_count: z.number().int().nonnegative(),
  read_at: z.iso.datetime(),
});
export type MarkThreadReadResponse = z.infer<typeof MarkThreadReadResponseSchema>;
