import { NextResponse } from 'next/server';
import { FamilyPanProfile } from '@/types/pan';
import crypto from 'crypto';
import { maskPan } from '@/services/duplicateEnforcer';
import { PanProfileCreateSchema, firstIssue } from '@/lib/security/schemas';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { sanitizeString } from '@/lib/security/sanitize';
import { publicErrorMessage } from '@/lib/security/apiError';

// In-memory store for server-side persistence (clean slate, zero mock dummy data)
let userPansStore: FamilyPanProfile[] = [];

export function getUserPansStore(): FamilyPanProfile[] {
  return userPansStore;
}

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const userId = user.id;

  const data = await DbRepositoryService.getPans(userId);
  return NextResponse.json({
    success: true,
    data,
    userId,
    databaseActive: DbRepositoryService.isDatabaseActive(),
  });
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const parsed = PanProfileCreateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { name, relationship, pan: cleanPan, broker, dematId, bankUpi } = parsed.data;

    const newProfile: FamilyPanProfile = {
      id: `pan_${crypto.randomUUID()}`,
      name: sanitizeString(name).slice(0, 100),
      relationship,
      pan: cleanPan,
      broker: sanitizeString(broker || 'Zerodha').slice(0, 50),
      dematId: dematId ? sanitizeString(dematId).slice(0, 30) : undefined,
      bankUpi: bankUpi ? sanitizeString(bankUpi).slice(0, 80) : undefined,
      createdAt: new Date().toISOString(),
    };

    // Duplicate check (keyed hash) and insert are atomic per user, so concurrent
    // requests for the same PAN cannot both register it.
    const saved = await DbRepositoryService.createPanIfAbsent(newProfile, userId, cleanPan);
    if (!saved) {
      return NextResponse.json(
        { success: false, error: 'This PAN is already registered in your family profiles.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      data: saved,
      message: `Successfully registered encrypted PAN profile for ${saved.name} (${maskPan(cleanPan)}).`,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ success: false, error: 'ID is required' }, { status: 400 });
    }

    const removed = await DbRepositoryService.deletePan(id, userId);
    if (!removed) {
      return NextResponse.json({ success: false, error: 'PAN profile not found.' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      message: 'PAN profile deleted successfully.',
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
