export interface Tier {
	group: string;
	name: string;
	/** null = unlimited */
	maxImages: number | null;
	admin?: boolean;
}

export function getTiers(env: Env): Tier[] {
	const raw = env.TIERS as unknown;
	const tiers = typeof raw === "string" ? JSON.parse(raw) : raw;
	if (!Array.isArray(tiers)) throw new Error("TIERS must be a JSON array");
	return tiers as Tier[];
}

/**
 * The first tier (in config order) whose group the user belongs to, or null if none.
 * A tier with group "*" matches every signed-in user, for providers without groups.
 */
export function resolveTier(env: Env, groups: string[]): Tier | null {
	const set = new Set(groups);
	return getTiers(env).find((t) => t.group === "*" || set.has(t.group)) ?? null;
}
