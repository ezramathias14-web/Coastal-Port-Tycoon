// Actions for Coastal Port Tycoon.
//
// The simulation runs client-side; the server is the durable save store.
// Slots: "autosave" plus manual slots "slot1".."slot3". Each save stores the
// full serialized game state (JSON) plus a small summary (day, money, stage)
// so the load menu can describe a slot without parsing the whole state.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const slotSchema = z.enum(["autosave", "slot1", "slot2", "slot3"]);

const saveSummary = z.object({
  slot: slotSchema,
  day: z.number(),
  money: z.number(),
  stage: z.number(),
  updatedAt: z.string(),
});

export const Actions = {
  listSaves: defineAction({
    description: "Lists which save slots exist for Coastal Port Tycoon, with day, money, stage and last-saved time for each.",
    request: z.object({}),
    response: z.object({ saves: z.array(saveSummary) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.gameSaves);
      return {
        saves: rows.map((r) => ({
          slot: r.slot as z.infer<typeof slotSchema>,
          day: r.day,
          money: r.money,
          stage: r.stage,
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    },
  }),

  loadSave: defineAction({
    description: "Loads the serialized game state stored in one save slot, or null when the slot is empty.",
    request: z.object({ slot: slotSchema }),
    response: z.object({ state: z.string().nullable(), updatedAt: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.gameSaves).where(eq(schema.gameSaves.slot, args.slot));
      const row = rows[0];
      if (!row) return { state: null, updatedAt: null };
      return { state: row.state, updatedAt: row.updatedAt.toISOString() };
    },
  }),

  saveGame: defineAction({
    description: "Stores the serialized game state into a save slot (autosave or a manual slot), replacing what was there.",
    request: z.object({
      slot: slotSchema,
      state: z.string().min(2).max(2_000_000),
      day: z.number().int().min(1).max(100000),
      money: z.number().int().min(-100_000_000_000).max(100_000_000_000),
      stage: z.number().int().min(1).max(5),
    }),
    response: z.object({ ok: z.literal(true), updatedAt: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; updatedAt: string }> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.gameSaves)
        .values({ slot: args.slot, state: args.state, day: args.day, money: Math.round(args.money), stage: args.stage, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.gameSaves.slot,
          set: { state: args.state, day: args.day, money: Math.round(args.money), stage: args.stage, updatedAt: now },
        });
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now.toISOString() };
    },
  }),

  deleteSave: defineAction({
    description: "Deletes one save slot so a fresh game can start clean.",
    request: z.object({ slot: slotSchema }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.gameSaves).where(eq(schema.gameSaves.slot, args.slot));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
