export type AccountRole = 'owner' | 'customer';
export type Session = { email: string; role: AccountRole };

export type ConnectionState =
	| 'online'
	| 'disconnected'
	| 'waiting_for_pairing'
	| 'refreshing_qr'
	| 'unavailable'
	| 'number_mismatch'
	| 'identity_unverified'
	| 'passkey_required'
	| 'starting'
	| 'paired'
	| 'activating'
	| 'activation_failed'
	| 'relink_required'
	| 'expired'
	| 'pairing_idle';

export type ConnectionStatus = {
	state: ConnectionState;
	qr?: string;
	expiresAt?: number;
	expiresInMs?: number;
	canRetry?: boolean;
};

export type InstanceControls = {
	revision: number;
	canReplace: boolean;
	canCancel: boolean;
	canRemove: boolean;
	removeBlockedReason?: 'managed' | 'checkout' | 'subscription' | 'paid_period' | null;
	endsAt: number | null;
};

export type InstanceDetails = {
	controls?: InstanceControls;
	complimentary?: boolean;
	activation: {
		id: string;
		whatsappNumber: string;
		aiEnabled: boolean;
		status: 'pending' | 'approved';
		createdAt: number;
		approvedAt: number | null;
		paidThrough: number | null;
	};
	aiStatus: 'not_included' | 'pending' | 'active' | 'expired';
	price: string;
	billingStatus: 'pending' | 'current' | 'expired';
};

export type Overview = {
	total: number;
	current: number;
	pending: number;
	recent: InstanceDetails[];
};

export type PaymentDetails = InstanceDetails & {
	stripeAction: 'checkout' | 'portal' | null;
};

export type AutomateSettings = {
	commands: {
		name: string;
		methods: string[];
		enabled: boolean;
		requirement?: string;
	}[];
	keyCreatedAt: number | null;
	canIssueKey: boolean;
	supported: boolean;
	events: string[];
	token?: string;
};

export type CommandMediaSlot = {
	id: string;
	command: 'antitodos' | 'wordle' | 'autostatus';
	label: string;
	kind: 'sticker' | 'image' | 'video';
	maxBytes: number;
	trimToSeconds?: number;
	configured: boolean;
};

export type TenantChatMessage = { role: 'user' | 'assistant'; content: string };

export type TenantAction = {
	id: string;
	chatId: string;
	chatName?: string | null;
	kind: 'text' | 'poll' | 'command';
	preview: string;
	source: string;
	status:
		| 'pending'
		| 'running'
		| 'completed'
		| 'failed'
		| 'uncertain'
		| 'cancelled'
		| 'expired';
	createdAt: number;
	detail?: string;
};

export type TenantAgent = {
	id: string;
	name: string;
	callback: string;
	canRequestActions: boolean;
	createdAt: number;
	expiresAt: number;
};

export type TenantSavedConversation = {
	id: string;
	title: string;
	updatedAt: number;
};

export type TenantAiState = {
	messages: TenantChatMessage[];
	conversationId: string | null;
	savedConversations: TenantSavedConversation[];
	actions: TenantAction[];
	agents: TenantAgent[];
	mcpUrl: string | null;
	assistantAvailable: boolean;
};

export type TenantConsent = {
	name: string;
	callback: string;
	canRequestActions: boolean;
	instances: InstanceDetails[];
};
