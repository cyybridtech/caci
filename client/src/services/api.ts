import {
  Member,
  Department,
  ServiceSession,
  AttendanceRecord,
  AttendanceStats,
  MemberAttendanceHistory,
  AnalyticsData,
  FinancialContribution,
  FinancialSummary,
  MessageLog,
  Celebrant,
  PledgeCampaign,
  MemberPledge,
  PledgePayment,
  AuthUser,
  SystemUser,
  UserRole,
  ChurchGroup,
  ChurchExpense,
  ExpenseSummary,
  ServicesFinancialAuditResponse
} from '../types/index.ts';

const BASE_URL = (import.meta.env.VITE_API_URL as string) || '/api';

const getAuthHeaders = (): HeadersInit => {
  const token = localStorage.getItem('caci_token');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
};

export const api = {
  // Authentication
  async login(username: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Login failed' }));
      throw new Error(err.error || 'Login failed');
    }
    return res.json();
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    const res = await fetch(`${BASE_URL}/auth/change-password`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ currentPassword, newPassword })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to change password' }));
      throw new Error(err.error || 'Failed to change password');
    }
    return res.json();
  },

  async getMe(): Promise<AuthUser> {
    const res = await fetch(`${BASE_URL}/auth/me`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch user session');
    return res.json();
  },

  // User Management
  async getUsers(): Promise<SystemUser[]> {
    const res = await fetch(`${BASE_URL}/users`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch system users');
    return res.json();
  },

  async createUser(data: { username: string; role: UserRole; cell?: ChurchGroup }): Promise<SystemUser> {
    const res = await fetch(`${BASE_URL}/users`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create user' }));
      throw new Error(err.error || 'Failed to create user');
    }
    return res.json();
  },

  async deleteUser(id: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/users/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to delete user');
    return res.json();
  },

  async resetUserPassword(id: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/users/${id}/reset-password`, {
      method: 'PATCH',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to reset password');
    return res.json();
  },

  // Members
  async getMembers(params?: { search?: string; group?: string; departmentId?: string; status?: string; stage?: string }): Promise<Member[]> {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.group && params.group !== 'ALL') query.append('group', params.group);
    if (params?.departmentId && params.departmentId !== 'ALL') query.append('departmentId', params.departmentId);
    if (params?.status && params.status !== 'ALL') query.append('status', params.status);
    if (params?.stage && params.stage !== 'ALL') query.append('stage', params.stage);

    const res = await fetch(`${BASE_URL}/members?${query.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch members');
    return res.json();
  },

  async getMember(id: string): Promise<Member> {
    const res = await fetch(`${BASE_URL}/members/${id}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch member details');
    return res.json();
  },

  async lookupMemberByQr(qrCode: string): Promise<Member> {
    const res = await fetch(`${BASE_URL}/members/qr/${encodeURIComponent(qrCode)}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Member not found' }));
      throw new Error(err.error || 'Member not found');
    }
    return res.json();
  },

  async getMemberAttendanceHistory(memberId: string): Promise<MemberAttendanceHistory> {
    const res = await fetch(`${BASE_URL}/members/${memberId}/attendance-history`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch member attendance records');
    return res.json();
  },

  async updateAssimilationStage(memberId: string, stage: string, group?: string): Promise<Member> {
    const res = await fetch(`${BASE_URL}/members/${memberId}/assimilation`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify({ assimilationStage: stage, churchGroup: group })
    });
    if (!res.ok) throw new Error('Failed to update assimilation stage');
    return res.json();
  },

  async createMember(data: any): Promise<Member> {
    const res = await fetch(`${BASE_URL}/members`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create member' }));
      throw new Error(err.message || err.error || 'Failed to create member');
    }
    return res.json();
  },

  async bulkCreateMembers(payload: {
    members: Array<{
      firstName: string;
      lastName: string;
      phone: string;
      email?: string;
      churchGroup?: ChurchGroup;
      role?: string;
      gender?: string;
    }>;
    defaultCell: ChurchGroup;
    defaultRole: string;
  }): Promise<{
    createdCount: number;
    rejectedCount: number;
    duplicateCount: number;
    created: Member[];
    rejected: Array<{ raw: string; reason: string }>;
    duplicates: Array<{ phone: string; name: string; reason: string }>;
  }> {
    const res = await fetch(`${BASE_URL}/members/bulk`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to import members' }));
      throw new Error(err.message || err.error || 'Failed to import members');
    }
    return res.json();
  },

  async updateMember(id: string, data: any): Promise<Member> {
    const res = await fetch(`${BASE_URL}/members/${id}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update member' }));
      throw new Error(err.message || err.error || 'Failed to update member');
    }
    return res.json();
  },

  async deleteMember(id: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/members/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete member' }));
      throw new Error(err.message || err.error || 'Failed to delete member');
    }
    return res.json();
  },

  // Departments
  async getDepartments(): Promise<Department[]> {
    const res = await fetch(`${BASE_URL}/departments`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch departments');
    return res.json();
  },

  async createDepartment(data: { name: string; description?: string; leaderName?: string }): Promise<Department> {
    const res = await fetch(`${BASE_URL}/departments`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to create department');
    return res.json();
  },

  async addMemberToDepartment(departmentId: string, memberId: string): Promise<Department> {
    const res = await fetch(`${BASE_URL}/departments/${departmentId}/members`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ memberId })
    });
    if (!res.ok) throw new Error('Failed to add member to department');
    return res.json();
  },

  async removeMemberFromDepartment(departmentId: string, memberId: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/departments/${departmentId}/members/${memberId}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to remove member from department');
    return res.json();
  },

  // Sessions & Date Selection
  async getActiveSession(): Promise<ServiceSession> {
    const res = await fetch(`${BASE_URL}/sessions/active`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch active session');
    return res.json();
  },

  async getSessionByDate(date: string, createIfNotFound?: boolean, serviceType?: string): Promise<ServiceSession | null> {
    const query = new URLSearchParams({ date });
    if (createIfNotFound) query.append('createIfNotFound', 'true');
    if (serviceType) query.append('serviceType', serviceType);

    const res = await fetch(`${BASE_URL}/sessions/by-date?${query.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch session for chosen date');
    return res.json();
  },

  async getSessions(): Promise<ServiceSession[]> {
    const res = await fetch(`${BASE_URL}/sessions`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch sessions');
    return res.json();
  },

  async createSession(data: { serviceDate?: string; serviceType: string; theme?: string; notes?: string }): Promise<ServiceSession> {
    const res = await fetch(`${BASE_URL}/sessions`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to create session');
    return res.json();
  },

  async deleteSession(sessionId: string): Promise<{ success: boolean; message: string }> {
    const res = await fetch(`${BASE_URL}/sessions/${sessionId}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete session' }));
      throw new Error(err.error || 'Failed to delete service session');
    }
    return res.json();
  },

  // Attendance & Analytics
  async getSessionAttendance(sessionId: string): Promise<AttendanceRecord[]> {
    const res = await fetch(`${BASE_URL}/attendance/session/${sessionId}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch session attendance');
    return res.json();
  },

  async checkIn(sessionId: string, memberId: string, markedBy?: string): Promise<{ message: string; record: AttendanceRecord; alreadyCheckedIn: boolean }> {
    const res = await fetch(`${BASE_URL}/attendance/check-in`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ sessionId, memberId, markedBy })
    });
    if (!res.ok) throw new Error('Failed to record attendance');
    return res.json();
  },

  async undoCheckIn(sessionId: string, memberId: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/attendance/undo`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ sessionId, memberId })
    });
    if (!res.ok) throw new Error('Failed to undo attendance');
    return res.json();
  },

  async getAttendanceStats(sessionId: string): Promise<AttendanceStats> {
    const res = await fetch(`${BASE_URL}/attendance/stats/${sessionId}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch attendance stats');
    return res.json();
  },

  async getAnalytics(): Promise<AnalyticsData> {
    const res = await fetch(`${BASE_URL}/attendance/analytics`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch analytics');
    return res.json();
  },

  // Finances
  async getFinances(params?: { category?: string; sessionId?: string; memberId?: string }): Promise<FinancialContribution[]> {
    const query = new URLSearchParams();
    if (params?.category && params.category !== 'ALL') query.append('category', params.category);
    if (params?.sessionId) query.append('sessionId', params.sessionId);
    if (params?.memberId) query.append('memberId', params.memberId);

    const res = await fetch(`${BASE_URL}/finances?${query.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch finances');
    return res.json();
  },

  async recordContribution(data: any): Promise<FinancialContribution> {
    const res = await fetch(`${BASE_URL}/finances`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to record contribution');
    return res.json();
  },

  async getFinancialSummary(): Promise<FinancialSummary> {
    const res = await fetch(`${BASE_URL}/finances/summary`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch financial summary');
    return res.json();
  },

  async getServicesFinancialAudit(search?: string): Promise<ServicesFinancialAuditResponse> {
    const query = new URLSearchParams();
    if (search && search.trim()) query.append('search', search.trim());
    const res = await fetch(`${BASE_URL}/finances/services-audit?${query.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch services financial audit');
    return res.json();
  },

  async getMemberGivingStatement(memberId: string): Promise<any> {
    const res = await fetch(`${BASE_URL}/finances/member/${memberId}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch member giving statement');
    return res.json();
  },

  async updateContribution(id: string, data: any): Promise<FinancialContribution> {
    const res = await fetch(`${BASE_URL}/finances/${id}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update contribution' }));
      throw new Error(err.error || 'Failed to update contribution');
    }
    return res.json();
  },

  async deleteContribution(id: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/finances/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete contribution' }));
      throw new Error(err.error || 'Failed to delete contribution');
    }
    return res.json();
  },

  // Expenses
  async getExpenses(params?: { category?: string }): Promise<ChurchExpense[]> {
    const query = new URLSearchParams();
    if (params?.category && params.category !== 'ALL') query.append('category', params.category);
    const res = await fetch(`${BASE_URL}/expenses?${query.toString()}`, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error('Failed to fetch expenses');
    return res.json();
  },

  async getExpenseSummary(): Promise<ExpenseSummary> {
    const res = await fetch(`${BASE_URL}/expenses/summary`, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error('Failed to fetch expense summary');
    return res.json();
  },

  async createExpense(data: any): Promise<ChurchExpense> {
    const res = await fetch(`${BASE_URL}/expenses`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create expense' }));
      throw new Error(err.error || 'Failed to create expense');
    }
    return res.json();
  },

  async updateExpense(id: string, data: any): Promise<ChurchExpense> {
    const res = await fetch(`${BASE_URL}/expenses/${id}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update expense' }));
      throw new Error(err.error || 'Failed to update expense');
    }
    return res.json();
  },

  async deleteExpense(id: string): Promise<{ success: boolean }> {
    const res = await fetch(`${BASE_URL}/expenses/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete expense' }));
      throw new Error(err.error || 'Failed to delete expense');
    }
    return res.json();
  },

  // Messaging
  async getMessageLogs(): Promise<MessageLog[]> {
    const res = await fetch(`${BASE_URL}/messages`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch message logs');
    return res.json();
  },

  async broadcastMessage(data: {
    targetType: string;
    memberIds?: string[];
    sessionId?: string;
    departmentId?: string;
    channel: 'SMS' | 'WHATSAPP';
    customMessage?: string;
    senderId?: string;
  }): Promise<{ success: boolean; sentCount: number; whatsappLinks?: { name: string; phone: string; url: string }[]; message: string; gateway?: any }> {
    const res = await fetch(`${BASE_URL}/messages/broadcast`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to broadcast' }));
      throw new Error(err.error || 'Failed to broadcast message');
    }
    return res.json();
  },

  async sendMessage(data: {
    channel: 'SMS' | 'WHATSAPP';
    recipientPhone: string;
    recipientName?: string;
    messageContent: string;
    category?: string;
    senderId?: string;
  }): Promise<{ success: boolean; log: MessageLog; whatsappUrl: string; gateway?: any }> {
    const res = await fetch(`${BASE_URL}/messages/send`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to send message' }));
      throw new Error(err.error || err.message || 'Failed to send message');
    }
    return res.json();
  },

  // Celebrations & Automated SMS
  async getTodayCelebrants(): Promise<Celebrant[]> {
    const res = await fetch(`${BASE_URL}/celebrations/today`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch today celebrants');
    return res.json();
  },

  async getUpcomingCelebrants(days = 7): Promise<Celebrant[]> {
    const res = await fetch(`${BASE_URL}/celebrations/upcoming?days=${days}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch upcoming celebrants');
    return res.json();
  },

  async dispatchCelebrationBlessings(data: {
    memberIds?: string[];
    customBirthdayTemplate?: string;
    customAnniversaryTemplate?: string;
    senderId?: string;
  }): Promise<{ success: boolean; message: string; result: any }> {
    const res = await fetch(`${BASE_URL}/celebrations/dispatch`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to dispatch celebration blessings');
    return res.json();
  },

  // Campaigns & Pledges
  async getCampaigns(): Promise<PledgeCampaign[]> {
    const res = await fetch(`${BASE_URL}/campaigns`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch campaigns');
    return res.json();
  },

  async getCampaign(id: string): Promise<PledgeCampaign> {
    const res = await fetch(`${BASE_URL}/campaigns/${id}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Failed to fetch campaign details');
    return res.json();
  },

  async createCampaign(data: {
    title: string;
    description?: string;
    targetAmount: number;
    category?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<PledgeCampaign> {
    const res = await fetch(`${BASE_URL}/campaigns`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to create campaign');
    return res.json();
  },

  async updateCampaign(campaignId: string, data: {
    title?: string;
    description?: string;
    targetAmount?: number;
    category?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<PledgeCampaign> {
    const res = await fetch(`${BASE_URL}/campaigns/${campaignId}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update campaign' }));
      throw new Error(err.message || err.error || 'Failed to update campaign');
    }
    return res.json();
  },

  async deleteCampaign(campaignId: string): Promise<{ success: boolean; message?: string }> {
    const res = await fetch(`${BASE_URL}/campaigns/${campaignId}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete campaign' }));
      throw new Error(err.message || err.error || 'Failed to delete campaign');
    }
    return res.json();
  },

  async createPledge(campaignId: string, data: {
    memberId?: string;
    donorName?: string;
    donorPhone?: string;
    pledgedAmount: number;
    dueDate?: string;
    notes?: string;
  }): Promise<MemberPledge> {
    const res = await fetch(`${BASE_URL}/campaigns/${campaignId}/pledges`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to record pledge');
    return res.json();
  },

  async updatePledge(pledgeId: string, data: {
    memberId?: string;
    donorName?: string;
    donorPhone?: string;
    pledgedAmount?: number;
    dueDate?: string;
    notes?: string;
  }): Promise<MemberPledge> {
    const res = await fetch(`${BASE_URL}/campaigns/pledges/${pledgeId}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update pledge' }));
      throw new Error(err.message || err.error || 'Failed to update pledge');
    }
    return res.json();
  },

  async deletePledge(pledgeId: string): Promise<{ success: boolean; message?: string }> {
    const res = await fetch(`${BASE_URL}/campaigns/pledges/${pledgeId}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete pledge' }));
      throw new Error(err.message || err.error || 'Failed to delete pledge');
    }
    return res.json();
  },

  async recordPledgePayment(pledgeId: string, data: {
    amount: number;
    paymentMethod?: string;
    notes?: string;
    transactionDate?: string;
  }): Promise<{ success: boolean; payment: PledgePayment; updatedPledge: MemberPledge; receiptNumber: string }> {
    const res = await fetch(`${BASE_URL}/campaigns/pledges/${pledgeId}/payments`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to record pledge payment');
    return res.json();
  },

  async sendPledgeReminders(campaignId: string, data: {
    customMessage?: string;
    senderId?: string;
  }): Promise<{ success: boolean; remindedCount: number; message: string; results: any[] }> {
    const res = await fetch(`${BASE_URL}/campaigns/${campaignId}/remind-sms`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to dispatch pledge reminders');
    return res.json();
  },

  // Batch Sync (Offline PWA)
  async syncOfflineData(data: {
    attendanceQueue: any[];
    contributionQueue: any[];
  }): Promise<{ success: boolean; syncedAttendanceCount: number; syncedContributionCount: number; message: string }> {
    const res = await fetch(`${BASE_URL}/sync`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error('Failed to sync offline data');
    return res.json();
  }
};
