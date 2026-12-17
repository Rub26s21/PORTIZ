import { NextRequest, NextResponse } from 'next/server';
import { syncScheduledRounds } from '@/lib/round-scheduler';

export async function GET(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization');
    // Optional Vercel Cron secret validation if configured in production env
    if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      return NextResponse.json({ error: 'Unauthorized cron request' }, { status: 401 });
    }

    const now = new Date().toISOString();
    const { autoStartedIds, autoClosedIds } = await syncScheduledRounds();

    return NextResponse.json({
      success: true,
      message: `Synced scheduled rounds: ${autoStartedIds.length} started, ${autoClosedIds.length} closed.`,
      auto_started_ids: autoStartedIds,
      auto_closed_ids: autoClosedIds,
      timestamp: now,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Cron execution error' }, { status: 500 });
  }
}
