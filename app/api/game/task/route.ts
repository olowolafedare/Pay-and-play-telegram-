import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";

export const runtime = "nodejs";

/** Tasks a player can mark as done. No Gome is paid for them. */
const TASK_KEYS = ["join_channel"] as const;

/**
 * Mark a task as done for this player, so the app can show its button greyed out ("Done ✓") from now on.
 * Body: { taskKey: "join_channel" }. Safe to call more than once. Returns { tasksDone: string[] }.
 */
export async function POST(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));
    const body = await req.json().catch(() => ({}));
    const taskKey = String(body.taskKey ?? "");
    if (!(TASK_KEYS as readonly string[]).includes(taskKey)) return NextResponse.json({ error: "Unknown task." }, { status: 400 });

    const u = await db.query("SELECT id FROM app_users WHERE telegram_id = $1", [user.id]);
    if (!u.rowCount) throw new Error("Complete Telegram sign-in first");
    const userId = u.rows[0].id;
    await db.query(
      "INSERT INTO task_claims(user_id, task_key, points_awarded) VALUES($1, $2, 0) ON CONFLICT (user_id, task_key) DO NOTHING",
      [userId, taskKey]
    );
    const done = await db.query("SELECT task_key FROM task_claims WHERE user_id = $1", [userId]);
    return NextResponse.json({ tasksDone: done.rows.map(r => String(r.task_key)) });
  } catch (e) {
    const m = e instanceof Error ? e.message : "Could not save the task";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") ? 503 : m.includes("signature") || m.includes("expired") ? 401 : 400 });
  }
}
