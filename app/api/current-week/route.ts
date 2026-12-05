import { NextResponse } from 'next/server';
import { nflverseClient } from '@/lib/nflverse/client';

export async function GET() {
  try {
    const currentWeek = await nflverseClient.getCurrentWeek();
    return NextResponse.json(currentWeek);
  } catch (error) {
    console.error('Failed to get current week:', error);
    return NextResponse.json(
      { error: 'Failed to get current week' },
      { status: 500 }
    );
  }
}
