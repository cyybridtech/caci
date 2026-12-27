import { Router, Request, Response } from 'express';
import { prisma } from '../db.js';
import { ChurchGroup, Gender, MemberStatus, MaritalStatus, AssimilationStage, UserRole } from '@prisma/client';
import { requireAuth, requireRole } from '../middleware/auth.js';

export const memberRouter = Router();

// Protect all member endpoints
memberRouter.use(requireAuth);

// GET /api/members/:id/attendance-history
memberRouter.get('/:id/attendance-history', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const currentUser = req.user!;

    const member = await prisma.member.findUnique({
      where: { id },
      include: {
        departments: {
          include: { department: true }
        }
      }
    });

    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    // Cell leader check
    if (currentUser.role === UserRole.CELL_LEADER && member.churchGroup !== currentUser.cell) {
      return res.status(403).json({ error: 'You can only view members from your assigned cell' });
    }

    const allSessions = await prisma.serviceSession.findMany({
      orderBy: { serviceDate: 'desc' }
    });

    const attendanceRecords = await prisma.attendanceRecord.findMany({
      where: { memberId: id },
      include: { session: true },
      orderBy: { checkInTime: 'desc' }
    });

    const attendedSessionIds = new Set(attendanceRecords.map((r) => r.sessionId));

    const attendedList = attendanceRecords.map((r: any) => ({
      sessionId: r.sessionId,
      serviceDate: r.session.serviceDate,
      serviceType: r.session.serviceType,
      theme: r.session.theme,
      checkInTime: r.checkInTime,
      markedBy: r.markedBy,
      status: 'PRESENT'
    }));

    const missedList = allSessions
      .filter((s) => !attendedSessionIds.has(s.id))
      .map((s) => ({
        sessionId: s.id,
        serviceDate: s.serviceDate,
        serviceType: s.serviceType,
        theme: s.theme,
        status: 'ABSENT'
      }));

    const totalSessions = allSessions.length;
    const attendedCount = attendedList.length;
    const attendanceRate = totalSessions > 0 ? Math.round((attendedCount / totalSessions) * 100) : 0;

    res.json({
      member,
      summary: {
        totalChurchServices: totalSessions,
        servicesAttended: attendedCount,
        servicesMissed: Math.max(0, totalSessions - attendedCount),
        attendancePercentage: attendanceRate
      },
      attendedList,
      missedList
    });
  } catch (error: any) {
    console.error('Error fetching member attendance history:', error);
    res.status(500).json({ error: 'Failed to fetch member attendance records' });
  }
});

// GET /api/members - list members
memberRouter.get('/', async (req: Request, res: Response) => {
  try {
    const { search, group, status, departmentId, stage } = req.query;
    const currentUser = req.user!;

    const whereClause: any = {};

    // Cell Leader can only see members in their own cell
    if (currentUser.role === UserRole.CELL_LEADER) {
      if (currentUser.cell) {
        whereClause.churchGroup = currentUser.cell as ChurchGroup;
      }
    } else if (group && ['JOY', 'FAITH', 'HOPE', 'LOVE'].includes(group as string)) {
      whereClause.churchGroup = group as ChurchGroup;
    }

    if (status && (status === 'ACTIVE' || status === 'INACTIVE')) {
      whereClause.status = status as MemberStatus;
    }

    if (stage && typeof stage === 'string' && stage !== 'ALL') {
      whereClause.assimilationStage = stage as AssimilationStage;
    }

    if (departmentId && typeof departmentId === 'string' && departmentId !== 'ALL') {
      whereClause.departments = {
        some: { departmentId }
      };
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim();
      whereClause.OR = [
        { firstName: { contains: q } },
        { lastName: { contains: q } },
        { phone: { contains: q } },
        { email: { contains: q } },
        { hometown: { contains: q } },
        { occupation: { contains: q } },
        { memberCode: { contains: q } }
      ];
    }

    const members = await prisma.member.findMany({
      where: whereClause,
      select: {
        id: true,
        memberCode: true,
        firstName: true,
        lastName: true,
        phone: true,
        email: true,
        gender: true,
        maritalStatus: true,
        churchGroup: true,
        role: true,
        status: true,
        dateOfBirth: true,
        weddingAnniversary: true,
        hometown: true,
        address: true,
        occupation: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        isWaterBaptized: true,
        isHolyGhostBaptized: true,
        assimilationStage: true,
        invitedBy: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        departments: {
          select: {
            departmentId: true,
            department: {
              select: { id: true, name: true }
            }
          }
        },
        _count: {
          select: { attendance: true, contributions: true, pledges: true }
        }
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }]
    });

    res.setHeader('Cache-Control', 'private, max-age=10');
    res.json(members);
  } catch (error: any) {
    console.error('Error fetching members:', error);
    res.status(500).json({ error: 'Failed to fetch members' });
  }
});

function parseDatePayload(val: any): Date | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === '' || val === 'null' || val === 'undefined') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [y, m, d] = trimmed.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    }
  }
  const parsed = new Date(val);
  return isNaN(parsed.getTime()) ? null : parsed;
}

const VALID_MEMBER_ROLES = [
  'First-Timer',
  'Member',
  'Elder',
  'Deacon',
  'Deaconess',
  'Usher',
  'Choir',
  'Pastor',
  'Protocol',
  'Media'
] as const;

function normalizeMemberRole(roleInput: unknown): { value?: string; error?: string } {
  if (roleInput === undefined || roleInput === null || roleInput === '') {
    return { value: undefined };
  }
  if (typeof roleInput !== 'string') {
    return { error: 'Invalid role format.' };
  }
  const compact = roleInput.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const roleMap: Record<string, string> = {
    firsttimer: 'First-Timer',
    firstvisit: 'First-Timer',
    visitor: 'First-Timer',
    member: 'Member',
    elder: 'Elder',
    deacon: 'Deacon',
    deaconess: 'Deaconess',
    usher: 'Usher',
    choir: 'Choir',
    pastor: 'Pastor',
    protocol: 'Protocol',
    media: 'Media'
  };
  const matched = roleMap[compact];
  if (!matched) {
    return {
      error: `Invalid member role "${roleInput.trim()}". Allowed roles: ${VALID_MEMBER_ROLES.join(', ')}.`
    };
  }
  return { value: matched };
}

// GET /api/members/:id - full member details including contributions and pledges
memberRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const currentUser = req.user!;

    const member = await prisma.member.findUnique({
      where: { id },
      include: {
        departments: {
          include: { department: true }
        },
        attendance: {
          include: { session: true },
          orderBy: { checkInTime: 'desc' },
          take: 30
        },
        contributions: {
          include: { session: true },
          orderBy: { transactionDate: 'desc' },
          take: 50
        },
        pledges: {
          include: {
            campaign: true,
            payments: {
              orderBy: { transactionDate: 'desc' }
            }
          },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    // Cell leader restriction
    if (currentUser.role === UserRole.CELL_LEADER && member.churchGroup !== currentUser.cell) {
      return res.status(403).json({ error: 'You can only view members from your assigned cell' });
    }

    // Cell leaders and Media Team cannot see member finances (pledges, tithes, welfare, offerings)
    if (currentUser.role === UserRole.CELL_LEADER || currentUser.role === UserRole.MEDIA_TEAM) {
      (member as any).contributions = [];
      (member as any).pledges = [];
    }

    res.json(member);
  } catch (error: any) {
    console.error('Error fetching member:', error);
    res.status(500).json({ error: 'Failed to fetch member details' });
  }
});

function normalizeGhanaPhoneStrict(raw: unknown): { phone: string | null; reason?: string } {
  if (raw === undefined || raw === null) {
    return { phone: null, reason: 'No phone number provided' };
  }
  // Strip invisible WhatsApp directional/formatting characters and non-breaking spaces
  const str = String(raw)
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();

  if (!str) {
    return { phone: null, reason: 'No phone number provided' };
  }

  // Reject WhatsApp handles/usernames explicitly
  if (str.startsWith('@') || !/\d/.test(str)) {
    return { phone: null, reason: 'WhatsApp username / name only (no phone number)' };
  }

  let cleaned = str.replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('00233')) {
    cleaned = '0' + cleaned.slice(5);
  } else if (cleaned.startsWith('+233')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('233') && cleaned.length >= 12) {
    cleaned = '0' + cleaned.slice(3);
  }

  // Handle "+233 (0) 24..." -> "0024..."
  if (cleaned.startsWith('00') && cleaned.length === 11) {
    cleaned = cleaned.slice(1);
  }

  // Reject if non-digits remain (e.g. mixed username/text)
  if (!/^\d+$/.test(cleaned)) {
    return { phone: null, reason: 'Contains non-numeric characters' };
  }

  if (cleaned.length !== 10) {
    return {
      phone: null,
      reason: `Invalid length (${cleaned.length} digits — Ghana numbers must be 10 digits)`
    };
  }

  if (!/^0(2[0-9]|5[0-9]|3[0-9])\d{7}$/.test(cleaned)) {
    return {
      phone: null,
      reason: 'Invalid Ghana network prefix (must start with 02, 05, or 03)'
    };
  }

  return { phone: cleaned };
}

// POST /api/members/bulk - batch import members (strictly requires valid unique Ghana phone)
memberRouter.post('/bulk', async (req: Request, res: Response) => {
  try {
    const currentUser = req.user!;

    if (currentUser.role === UserRole.FINANCE) {
      return res.status(403).json({ error: 'Finance role is not authorized to import members' });
    }

    const { members, defaultCell, defaultRole } = req.body;
    if (!Array.isArray(members) || members.length === 0) {
      return res.status(400).json({ error: 'Please provide a non-empty list of contacts to import.' });
    }
    if (members.length > 500) {
      return res.status(400).json({ error: 'Maximum 500 contacts can be imported per batch.' });
    }

    const normalizedDefaultRole = normalizeMemberRole(defaultRole || 'Member');
    if (normalizedDefaultRole.error) {
      return res.status(400).json({ error: normalizedDefaultRole.error });
    }

    const validCells = ['JOY', 'FAITH', 'HOPE', 'LOVE'];
    const resolvedDefaultCell: ChurchGroup =
      currentUser.role === UserRole.CELL_LEADER
        ? ((currentUser.cell as ChurchGroup) || ChurchGroup.JOY)
        : validCells.includes(defaultCell)
        ? (defaultCell as ChurchGroup)
        : ChurchGroup.JOY;

    // Fetch existing phones & member codes once (no N+1 queries)
    const existingRecords = await prisma.member.findMany({
      select: {
        id: true,
        firstName: true,
        lastName: true,
        phone: true,
        memberCode: true
      }
    });

    const existingPhoneMap = new Map<string, { firstName: string; lastName: string; memberCode: string | null }>();
    let maxMemberNumber = 0;

    for (const rec of existingRecords) {
      if (rec.memberCode && rec.memberCode.startsWith('CACI-')) {
        const num = parseInt(rec.memberCode.replace('CACI-', ''), 10);
        if (!isNaN(num) && num > maxMemberNumber) {
          maxMemberNumber = num;
        }
      }
      if (rec.phone) {
        const norm = normalizeGhanaPhoneStrict(rec.phone).phone;
        if (norm) {
          existingPhoneMap.set(norm, {
            firstName: rec.firstName,
            lastName: rec.lastName,
            memberCode: rec.memberCode
          });
        }
      }
    }

    const seenPhonesInBatch = new Set<string>();
    const toCreate: Array<{
      memberCode: string;
      firstName: string;
      lastName: string;
      phone: string;
      email: string | null;
      gender: Gender;
      maritalStatus: MaritalStatus;
      churchGroup: ChurchGroup;
      role: string;
      status: MemberStatus;
      assimilationStage: AssimilationStage;
    }> = [];
    const rejected: Array<{ raw: string; reason: string }> = [];
    const duplicates: Array<{ phone: string; name: string; reason: string }> = [];

    for (const entry of members) {
      const rawLabel = [entry?.firstName, entry?.lastName, entry?.phone].filter(Boolean).join(' ').trim() || '(empty entry)';

      // Strict requirement: every bulk-imported contact MUST have a valid Ghana phone number
      const phoneResult = normalizeGhanaPhoneStrict(entry?.phone);
      if (!phoneResult.phone) {
        rejected.push({
          raw: rawLabel,
          reason: phoneResult.reason || 'Invalid or missing phone number'
        });
        continue;
      }

      const cleanPhone = phoneResult.phone;

      // Check existing database duplicates (by normalized 10-digit phone)
      const dbMatch = existingPhoneMap.get(cleanPhone);
      if (dbMatch) {
        duplicates.push({
          phone: cleanPhone,
          name: `${entry?.firstName || ''} ${entry?.lastName || ''}`.trim() || cleanPhone,
          reason: `Already registered to ${dbMatch.firstName} ${dbMatch.lastName} (${dbMatch.memberCode || 'CACI'})`
        });
        continue;
      }

      // Check duplicates inside this batch
      if (seenPhonesInBatch.has(cleanPhone)) {
        duplicates.push({
          phone: cleanPhone,
          name: `${entry?.firstName || ''} ${entry?.lastName || ''}`.trim() || cleanPhone,
          reason: 'Duplicate phone number in batch'
        });
        continue;
      }
      seenPhonesInBatch.add(cleanPhone);

      const rawFirst = typeof entry?.firstName === 'string'
        ? entry.firstName.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '').trim()
        : '';
      const rawLast = typeof entry?.lastName === 'string'
        ? entry.lastName.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '').trim()
        : '';

      const firstName = rawFirst || 'Member';
      const lastName = rawLast || cleanPhone.slice(-4);

      const entryRoleCheck = entry?.role ? normalizeMemberRole(entry.role) : { value: normalizedDefaultRole.value || 'Member' };
      const finalRole = entryRoleCheck.error ? (normalizedDefaultRole.value || 'Member') : (entryRoleCheck.value || 'Member');

      const targetCell: ChurchGroup =
        currentUser.role === UserRole.CELL_LEADER
          ? resolvedDefaultCell
          : validCells.includes(entry?.churchGroup)
          ? (entry.churchGroup as ChurchGroup)
          : resolvedDefaultCell;

      const genderVal: Gender =
        entry?.gender === 'FEMALE'
          ? Gender.FEMALE
          : entry?.gender === 'OTHER'
          ? Gender.OTHER
          : Gender.MALE;

      maxMemberNumber += 1;
      const memberCode = `CACI-${String(maxMemberNumber).padStart(3, '0')}`;

      toCreate.push({
        memberCode,
        firstName,
        lastName,
        phone: cleanPhone,
        email: typeof entry?.email === 'string' && entry.email.trim() ? entry.email.trim() : null,
        gender: genderVal,
        maritalStatus: MaritalStatus.SINGLE,
        churchGroup: targetCell,
        role: finalRole,
        status: MemberStatus.ACTIVE,
        assimilationStage:
          finalRole === 'First-Timer' ? AssimilationStage.FIRST_VISIT : AssimilationStage.REGULAR_MEMBER
      });
    }

    let createdMembers: any[] = [];
    if (toCreate.length > 0) {
      await prisma.member.createMany({
        data: toCreate,
        skipDuplicates: true
      });

      createdMembers = await prisma.member.findMany({
        where: {
          phone: { in: toCreate.map((m) => m.phone) }
        },
        select: {
          id: true,
          memberCode: true,
          firstName: true,
          lastName: true,
          phone: true,
          email: true,
          gender: true,
          maritalStatus: true,
          churchGroup: true,
          role: true,
          status: true,
          dateOfBirth: true,
          weddingAnniversary: true,
          hometown: true,
          address: true,
          occupation: true,
          emergencyContactName: true,
          emergencyContactPhone: true,
          isWaterBaptized: true,
          isHolyGhostBaptized: true,
          assimilationStage: true,
          invitedBy: true,
          notes: true,
          createdAt: true,
          updatedAt: true,
          departments: {
            select: {
              departmentId: true,
              department: { select: { id: true, name: true } }
            }
          },
          _count: {
            select: { attendance: true, contributions: true, pledges: true }
          }
        }
      });
    }

    res.status(201).json({
      createdCount: createdMembers.length,
      rejectedCount: rejected.length,
      duplicateCount: duplicates.length,
      created: createdMembers,
      rejected,
      duplicates
    });
  } catch (error: any) {
    console.error('Error bulk importing members:', error);
    res.status(500).json({ error: 'Failed to bulk import members', message: error.message });
  }
});

// POST /api/members - create member (Admin, Cell Leader)
memberRouter.post('/', async (req: Request, res: Response) => {
  try {
    const currentUser = req.user!;

    if (currentUser.role === UserRole.FINANCE) {
      return res.status(403).json({ error: 'Finance role is not authorized to create members' });
    }

    const {
      firstName,
      lastName,
      photoUrl,
      phone,
      email,
      gender,
      maritalStatus,
      churchGroup,
      role,
      status,
      dateOfBirth,
      weddingAnniversary,
      hometown,
      address,
      occupation,
      emergencyContactName,
      emergencyContactPhone,
      isWaterBaptized,
      isHolyGhostBaptized,
      assimilationStage,
      invitedBy,
      notes,
      departmentIds
    } = req.body;

    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required' });
    }

    // ── Phone validation: must be a valid 10-digit Ghana number ─────────────
    if (phone && phone.trim()) {
      const normalised = phone.trim().replace(/[\s\-().]/g, '');
      // Accept 0XX or +233XX (strip to 10 digits starting with 0)
      const local = normalised.startsWith('+233')
        ? '0' + normalised.slice(4)
        : normalised.startsWith('233')
        ? '0' + normalised.slice(3)
        : normalised;
      const ghanaRegex = /^0(2[0-9]|5[0-9])\d{7}$/;
      if (!ghanaRegex.test(local)) {
        return res.status(400).json({
          error: `Invalid phone number "${phone.trim()}". Please enter a valid 10-digit Ghana number (e.g. 0241234567).`
        });
      }
    }

    // ── Duplicate phone detection ────────────────────────────────────────────
    if (phone && phone.trim()) {
      const cleanPhone = phone.trim();
      const duplicate = await prisma.member.findFirst({
        where: { phone: cleanPhone },
        select: { id: true, firstName: true, lastName: true, memberCode: true }
      });
      if (duplicate) {
        return res.status(409).json({
          error: `Phone number ${cleanPhone} is already registered to ${duplicate.firstName} ${duplicate.lastName} (${duplicate.memberCode || 'CACI'}).`,
          code: 'DUPLICATE_PHONE',
          existingMember: duplicate
        });
      }
    }

    // ── Duplicate member detection (same full name) ──────────────────────────
    const existingByName = await prisma.member.findFirst({
      where: {
        firstName: { equals: firstName.trim() },
        lastName: { equals: lastName.trim() }
      },
      select: { id: true, firstName: true, lastName: true, memberCode: true, churchGroup: true }
    });
    if (existingByName) {
      return res.status(409).json({
        error: `A member named "${firstName.trim()} ${lastName.trim()}" already exists (${existingByName.memberCode || 'CACI'}, ${existingByName.churchGroup} Cell). Please check the directory before adding a duplicate.`,
        code: 'DUPLICATE_MEMBER',
        existingMember: existingByName
      });
    }

    // Cell leader forces member into their own cell
    let targetCell: ChurchGroup = ChurchGroup.JOY;
    if (currentUser.role === UserRole.CELL_LEADER) {
      targetCell = (currentUser.cell as ChurchGroup) || ChurchGroup.JOY;
    } else if (churchGroup && ['JOY', 'FAITH', 'HOPE', 'LOVE'].includes(churchGroup)) {
      targetCell = churchGroup as ChurchGroup;
    }

    // Use the highest existing code to prevent P2002 duplicate collisions
    const lastMember = await prisma.member.findFirst({
      where: { memberCode: { startsWith: 'CACI-' } },
      orderBy: { memberCode: 'desc' },
      select: { memberCode: true },
    });
    const lastNumber = lastMember?.memberCode
      ? parseInt(lastMember.memberCode.replace('CACI-', ''), 10)
      : 0;
    const memberCode = `CACI-${String((isNaN(lastNumber) ? 0 : lastNumber) + 1).padStart(3, '0')}`;

    const normalizedRole = normalizeMemberRole(role);
    if (normalizedRole.error) {
      return res.status(400).json({ error: normalizedRole.error });
    }
    const finalRole = normalizedRole.value || 'Member';
    const finalStage =
      (assimilationStage as AssimilationStage) ||
      (finalRole === 'First-Timer' ? AssimilationStage.FIRST_VISIT : AssimilationStage.REGULAR_MEMBER);

    const newMember = await prisma.member.create({
      data: {
        memberCode,
        photoUrl: photoUrl || null,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phone ? phone.trim() : null,
        email: email ? email.trim() : null,
        gender: (gender as Gender) || Gender.MALE,
        maritalStatus: (maritalStatus as MaritalStatus) || MaritalStatus.SINGLE,
        churchGroup: targetCell,
        role: finalRole,
        status: status === 'INACTIVE' ? MemberStatus.INACTIVE : MemberStatus.ACTIVE,
        dateOfBirth: parseDatePayload(dateOfBirth) || null,
        weddingAnniversary: parseDatePayload(weddingAnniversary) || null,
        hometown: hometown ? hometown.trim() : null,
        address: address ? address.trim() : null,
        occupation: occupation ? occupation.trim() : null,
        emergencyContactName: emergencyContactName ? emergencyContactName.trim() : null,
        emergencyContactPhone: emergencyContactPhone ? emergencyContactPhone.trim() : null,
        isWaterBaptized: Boolean(isWaterBaptized),
        isHolyGhostBaptized: Boolean(isHolyGhostBaptized),
        assimilationStage: finalStage,
        invitedBy: invitedBy ? invitedBy.trim() : null,
        notes: notes ? notes.trim() : null,
        departments: departmentIds && Array.isArray(departmentIds) ? {
          create: departmentIds.map((deptId: string) => ({
            department: { connect: { id: deptId } }
          }))
        } : undefined
      },
      include: {
        departments: {
          select: {
            departmentId: true,
            department: {
              select: { id: true, name: true }
            }
          }
        },
        _count: {
          select: { attendance: true, contributions: true, pledges: true }
        }
      }
    });

    res.status(201).json(newMember);
  } catch (error: any) {
    console.error('Error creating member:', error);
    res.status(500).json({
      error: 'Failed to create member',
      message: error.message,
      code: error.code,
    });
  }
});

// PUT /api/members/:id - update member
memberRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const currentUser = req.user!;

    if (currentUser.role === UserRole.FINANCE) {
      return res.status(403).json({ error: 'Not authorized to update members' });
    }

    const existing = await prisma.member.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Member not found' });
    }

    if (currentUser.role === UserRole.CELL_LEADER && existing.churchGroup !== currentUser.cell) {
      return res.status(403).json({ error: 'You can only edit members within your assigned cell' });
    }

    const {
      firstName,
      lastName,
      photoUrl,
      phone,
      email,
      gender,
      maritalStatus,
      churchGroup,
      role,
      status,
      dateOfBirth,
      weddingAnniversary,
      hometown,
      address,
      occupation,
      emergencyContactName,
      emergencyContactPhone,
      isWaterBaptized,
      isHolyGhostBaptized,
      assimilationStage,
      invitedBy,
      notes
    } = req.body;

    // ── Phone validation on update ─────────────────────────────────────────────
    if (phone !== undefined && phone !== null && phone.trim() !== '') {
      const normalised = phone.trim().replace(/[\s\-().]/g, '');
      const local = normalised.startsWith('+233')
        ? '0' + normalised.slice(4)
        : normalised.startsWith('233')
        ? '0' + normalised.slice(3)
        : normalised;
      const ghanaRegex = /^0(2[0-9]|5[0-9])\d{7}$/;
      if (!ghanaRegex.test(local)) {
        return res.status(400).json({
          error: `Invalid phone number "${phone.trim()}". Please enter a valid 10-digit Ghana number (e.g. 0241234567).`
        });
      }

      // Check duplicate phone (excluding this member)
      const duplicatePhone = await prisma.member.findFirst({
        where: {
          phone: phone.trim(),
          NOT: { id }
        },
        select: { id: true, firstName: true, lastName: true, memberCode: true }
      });
      if (duplicatePhone) {
        return res.status(409).json({
          error: `Phone number ${phone.trim()} is already assigned to ${duplicatePhone.firstName} ${duplicatePhone.lastName} (${duplicatePhone.memberCode || 'CACI'}).`,
          code: 'DUPLICATE_PHONE',
          existingMember: duplicatePhone
        });
      }
    }

    // ── Duplicate member name check on update (excluding this member) ────────
    const targetFirst = firstName ? firstName.trim() : existing.firstName;
    const targetLast = lastName ? lastName.trim() : existing.lastName;
    if (firstName || lastName) {
      const duplicateName = await prisma.member.findFirst({
        where: {
          firstName: { equals: targetFirst },
          lastName: { equals: targetLast },
          NOT: { id }
        },
        select: { id: true, firstName: true, lastName: true, memberCode: true, churchGroup: true }
      });
      if (duplicateName) {
        return res.status(409).json({
          error: `A member named "${targetFirst} ${targetLast}" already exists (${duplicateName.memberCode || 'CACI'}, ${duplicateName.churchGroup} Cell).`,
          code: 'DUPLICATE_MEMBER',
          existingMember: duplicateName
        });
      }
    }

    let targetCell = undefined;
    if ((currentUser.role === UserRole.ADMIN || currentUser.role === UserRole.MEDIA_TEAM || currentUser.role === UserRole.DEVELOPER) && churchGroup && ['JOY', 'FAITH', 'HOPE', 'LOVE'].includes(churchGroup)) {
      targetCell = churchGroup as ChurchGroup;
    }

    const normalizedRole = normalizeMemberRole(role);
    if (normalizedRole.error) {
      return res.status(400).json({ error: normalizedRole.error });
    }

    const updated = await prisma.member.update({
      where: { id },
      data: {
        firstName: firstName ? firstName.trim() : undefined,
        lastName: lastName ? lastName.trim() : undefined,
        photoUrl: photoUrl !== undefined ? photoUrl : undefined,
        phone: phone !== undefined ? (phone ? phone.trim() : null) : undefined,
        email: email !== undefined ? (email ? email.trim() : null) : undefined,
        gender: gender || undefined,
        maritalStatus: maritalStatus || undefined,
        churchGroup: targetCell,
        role: normalizedRole.value,
        status: status ? (status === 'INACTIVE' ? MemberStatus.INACTIVE : MemberStatus.ACTIVE) : undefined,
        dateOfBirth: parseDatePayload(dateOfBirth),
        weddingAnniversary: parseDatePayload(weddingAnniversary),
        hometown: hometown !== undefined ? (hometown ? hometown.trim() : null) : undefined,
        address: address !== undefined ? (address ? address.trim() : null) : undefined,
        occupation: occupation !== undefined ? (occupation ? occupation.trim() : null) : undefined,
        emergencyContactName: emergencyContactName !== undefined ? (emergencyContactName ? emergencyContactName.trim() : null) : undefined,
        emergencyContactPhone: emergencyContactPhone !== undefined ? (emergencyContactPhone ? emergencyContactPhone.trim() : null) : undefined,
        isWaterBaptized: isWaterBaptized !== undefined ? Boolean(isWaterBaptized) : undefined,
        isHolyGhostBaptized: isHolyGhostBaptized !== undefined ? Boolean(isHolyGhostBaptized) : undefined,
        assimilationStage: assimilationStage || undefined,
        invitedBy: invitedBy !== undefined ? (invitedBy ? invitedBy.trim() : null) : undefined,
        notes: notes !== undefined ? (notes ? notes.trim() : null) : undefined
      },
      include: {
        departments: {
          select: {
            departmentId: true,
            department: {
              select: { id: true, name: true }
            }
          }
        },
        _count: {
          select: { attendance: true, contributions: true, pledges: true }
        }
      }
    });

    const { departmentIds } = req.body;
    if (departmentIds && Array.isArray(departmentIds)) {
      await prisma.memberDepartment.deleteMany({
        where: { memberId: id }
      });
      if (departmentIds.length > 0) {
        await prisma.memberDepartment.createMany({
          data: departmentIds.map((deptId: string) => ({
            memberId: id,
            departmentId: deptId
          }))
        });
      }
    }

    const finalUpdated = await prisma.member.findUnique({
      where: { id },
      include: {
        departments: {
          select: {
            departmentId: true,
            department: {
              select: { id: true, name: true }
            }
          }
        },
        _count: {
          select: { attendance: true, contributions: true, pledges: true }
        }
      }
    });

    res.json(finalUpdated || updated);
  } catch (error: any) {
    console.error('Error updating member:', error);
    res.status(500).json({ error: 'Failed to update member' });
  }
});

// PATCH /api/members/:id/assimilation - update stage
memberRouter.patch('/:id/assimilation', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { assimilationStage, churchGroup } = req.body;
    const currentUser = req.user!;

    const existing = await prisma.member.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Member not found' });

    // Cell leaders can only operate on members of their own cell,
    // OR on unassigned visitors they are advancing into their cell
    if (
      currentUser.role === UserRole.CELL_LEADER &&
      existing.churchGroup !== null &&
      existing.churchGroup !== currentUser.cell
    ) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Determine the new church group
    const validCells = ['JOY', 'FAITH', 'HOPE', 'LOVE'];
    let newChurchGroup: ChurchGroup | undefined = undefined;

    if (churchGroup && validCells.includes(churchGroup)) {
      if (
        currentUser.role === UserRole.ADMIN ||
        currentUser.role === UserRole.DEVELOPER ||
        // Cell leaders may assign to their own cell only
        (currentUser.role === UserRole.CELL_LEADER && churchGroup === currentUser.cell)
      ) {
        newChurchGroup = churchGroup as ChurchGroup;
      }
    }

    // When fully integrated, auto-promote role from First-Timer → Member
    const isIntegrated = assimilationStage === 'ASSIGNED_GROUP';
    const rolePromotion = isIntegrated && existing.role === 'First-Timer' ? 'Member' : undefined;

    await prisma.member.update({
      where: { id },
      data: {
        assimilationStage: assimilationStage || undefined,
        churchGroup: newChurchGroup,
        ...(rolePromotion ? { role: rolePromotion } : {}),
      }
    });

    // Return full member with departments and counts so UI card doesn't lose data
    const fullMember = await prisma.member.findUnique({
      where: { id },
      include: {
        departments: {
          include: {
            department: {
              select: { id: true, name: true }
            }
          }
        },
        _count: {
          select: { attendance: true, contributions: true, pledges: true }
        }
      }
    });

    res.json(fullMember);
  } catch (error: any) {
    console.error('Error updating assimilation:', error);
    res.status(500).json({ error: 'Failed to update assimilation stage' });
  }
});


// DELETE /api/members/:id - restricted to ADMIN and DEVELOPER only
memberRouter.delete('/:id', requireRole(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.CELL_LEADER), async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const currentUser = req.user!;

    const member = await prisma.member.findUnique({ where: { id } });
    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    if (currentUser.role === UserRole.CELL_LEADER && member.churchGroup !== currentUser.cell) {
      return res.status(403).json({ error: 'You can only delete members in your assigned cell' });
    }

    // Safely delete all dependent records in transaction to prevent TiDB foreign key constraint failures
    await prisma.$transaction([
      prisma.memberDepartment.deleteMany({ where: { memberId: id } }),
      prisma.attendanceRecord.deleteMany({ where: { memberId: id } }),
      prisma.celebrationLog.deleteMany({ where: { memberId: id } }),
      prisma.financialContribution.deleteMany({ where: { memberId: id } }),
      prisma.memberPledge.deleteMany({ where: { memberId: id } }),
      prisma.member.delete({ where: { id } })
    ]);

    res.json({ success: true, message: 'Member deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting member:', error);
    res.status(500).json({ error: 'Failed to delete member' });
  }
});
