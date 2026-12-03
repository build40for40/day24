import { describe, expect, it } from "vitest";
import { migrate, SCHEMA_VERSION } from "./schema";
import { withSql } from "./testing";

const RECALL_INDEX = ["recall_index", ...["config", "content", "data", "docsize", "idx"].map((shadow) => `recall_index_${shadow}`)];
const TABLES = ["custom_exercises", "file_versions", "files", "injuries", "links", "programs", ...RECALL_INDEX, "schema_migrations", "set_logs", "settings", "weeks", "workout_items", "workouts"];

describe("migrate", () => {
  it("creates every table once, and reports the version it started from", async () => {
    await withSql((sql) => {
      const tables = sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").toArray();
      expect(tables.map((t) => t.name)).toEqual(TABLES);
      expect(migrate(sql, "2026-12-03T14:05:00.000Z")).toBe(SCHEMA_VERSION);
    });
  });

  it("allows only one active program and checks pain is out of ten", async () => {
    await withSql((sql) => {
      const program = "INSERT INTO programs (id, title, status, started_on, created_at, updated_at) VALUES (?, 'Fake block', ?, '2026-11-30', 'x', 'x')";
      sql.exec(program, "pg_aaaaaaaaaa", "active");
      sql.exec(program, "pg_bbbbbbbbbb", "ended");
      expect(() => sql.exec(program, "pg_cccccccccc", "active")).toThrow();
      const workout = "INSERT INTO workouts (id, week_start, date, kind, title, pain, created_at, updated_at) VALUES (?, '2026-11-30', '2026-12-03', 'gym', 'Fake legs', ?, 'x', 'x')";
      sql.exec(workout, "wk_aaaaaaaaaa", 10);
      expect(() => sql.exec(workout, "wk_bbbbbbbbbb", 11)).toThrow();
    });
  });
});
