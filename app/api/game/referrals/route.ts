import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getInitData, verifyTelegramInitData } from "@/lib/telegram";

export const runtime = "nodejs";

/** The signed-in player's own referrals: friends who joined through their link (newest first, up to 100). */
export async function GET(req: Request) {
  try {
    const { user } = verifyTelegramInitData(getInitData(req));
    const r = await db.query(
      `SELECT f.first_name, f.username, r.bonus_awarded, r.status, r.created_at
         FROM referrals r
         JOIN app_users me ON me.id = r.referrer_user_id
         JOIN app_users f ON f.id = r.referred_user_id
        WHERE me.telegram_id = $1
        ORDER BY r.created_at DESC
        LIMIT 100`,
      [user.id]
    );
    const total = await db.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(r.bonus_awarded), 0)::bigint AS bonus
         FROM referrals r JOIN app_users me ON me.id = r.referrer_user_id WHERE me.telegram_id = $1`,
      [user.id]
    );
    return NextResponse.json({
      total: Number(total.rows[0].n),
      bonusCents: Number(total.rows[0].bonus),
      referrals: r.rows.map(x => ({
        name: x.first_name as string,
        username: (x.username as string | null) ?? null,
        bonusCents: Number(x.bonus_awarded),
        joinedAt: new Date(x.created_at).toISOString(),
        /** Friend joined but hasn't watched a paid ad yet, so the bonus isn't paid yet. */
        pending: x.status === "registered",
      })),
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : "Could not load referrals";
    return NextResponse.json({ error: m }, { status: m.includes("not configured") ? 503 : 401 });
  }
}
