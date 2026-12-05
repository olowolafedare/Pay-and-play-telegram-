import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";
import { CHANNEL_REWARD_CENTS, CHANNEL_TASK_KEY, isChannelMember } from "@/lib/channel";

export const runtime = "nodejs";

/**
 * Claim the "Join our channel" reward.
 * Anti-cheat: the bot first checks with Telegram that the player really is in the channel, and the reward
 * is recorded once per player forever (task_claims has UNIQUE(user_id, task_key)). Leaving and joining
 * again never pays a second time.
 */
export async function POST(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));

    const me = await db.query(
      `SELECT u.id, EXISTS(SELECT 1 FROM task_claims t WHERE t.user_id = u.id AND t.task_key = $2) AS claimed
         FROM app_users u WHERE u.telegram_id = $1`,
      [user.id, CHANNEL_TASK_KEY]
    );
    if (!me.rowCount) throw new Error("Sign in first");
    if (me.rows[0].claimed) return NextResponse.json({ error: "You've already claimed this reward." }, { status: 409 });

    if (!(await isChannelMember(user.id))) {
      return NextResponse.json({ error: "We couldn't find you in the channel yet. Join it first, then tap Check again." }, { status: 400 });
    }

    const userId = me.rows[0].id;
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const claim = await c.query(
        "INSERT INTO task_claims(user_id, task_key, points_awarded) VALUES($1, $2, $3) ON CONFLICT (user_id, task_key) DO NOTHING RETURNING id",
        [userId, CHANNEL_TASK_KEY, CHANNEL_REWARD_CENTS]
      );
      if (!claim.rowCount) {
        await c.query("ROLLBACK");
        return NextResponse.json({ error: "You've already claimed this reward." }, { status: 409 });
      }
      await c.query(
        "UPDATE rewards_wallets SET points = points + $1, lifetime_earned = lifetime_earned + $1, updated_at = NOW() WHERE user_id = $2",
        [CHANNEL_REWARD_CENTS, userId]
      );
      await c.query(
        `INSERT INTO rewards_transactions(user_id, type, points, idempotency_key, metadata)
         VALUES($1, 'task_reward', $2, $3, $4) ON CONFLICT (idempotency_key) DO NOTHING`,
        [userId, CHANNEL_REWARD_CENTS, "task:" + CHANNEL_TASK_KEY + ":" + userId, JSON.stringify({ task: CHANNEL_TASK_KEY })]
      );
      const w = await c.query("SELECT points FROM rewards_wallets WHERE user_id = $1", [userId]);
      await c.query("COMMIT");
      return NextResponse.json({ ok: true, rewardCents: CHANNEL_REWARD_CENTS, gomeCents: Number(w.rows[0].points) });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "Claim failed";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") || m.includes("not set up") ? 503 : 400 });
  }
}
