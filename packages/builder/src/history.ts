/** Local-only build history. Nothing here is ever transmitted. */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const dataDir = () => process.env.HTML2APK_HOME ?? path.join(homedir(), ".html2apk");

export interface BuildRecord {
  id: string; project: string; date: string; durationMs: number; status: "success" | "blocked" | "failed";
  toolVersion: string; policyVersion: string; verdict?: string; artifact?: string; sha256?: string; error?: string;
}

async function open() {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir(), "history.db"));
  db.exec("CREATE TABLE IF NOT EXISTS builds (id TEXT PRIMARY KEY, date TEXT NOT NULL, record TEXT NOT NULL)");
  return db;
}

export async function saveRecord(record: BuildRecord): Promise<void> {
  const db = await open();
  db.prepare("INSERT OR REPLACE INTO builds VALUES (?, ?, ?)").run(record.id, record.date, JSON.stringify(record));
  db.close();
}

export async function listRecords(limit = 50): Promise<BuildRecord[]> {
  const db = await open();
  const rows = db.prepare("SELECT record FROM builds ORDER BY date DESC LIMIT ?").all(limit) as { record: string }[];
  db.close();
  return rows.map((r) => JSON.parse(r.record) as BuildRecord);
}

export async function clearRecords(): Promise<void> {
  const db = await open();
  db.exec("DELETE FROM builds");
  db.close();
}
