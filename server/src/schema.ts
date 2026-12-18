// Drizzle schema for Coastal Port Tycoon.
//
// The game itself is a client-side simulation; the server only persists
// save slots. Each slot stores the full serialized game state as JSON text
// so a reload resumes the exact same port (money, buildings, stocks, day).

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const gameSaves = sqliteTable("game_saves", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slot: text("slot").notNull().unique(),
  state: text("state").notNull(),
  day: integer("day").notNull().default(1),
  money: integer("money").notNull().default(0),
  stage: integer("stage").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
